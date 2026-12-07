import { BadRequestException, Inject, Injectable, InternalServerErrorException, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from 'src/prisma/prisma.service';
import { avisarCursoAprobado } from '../avisar-aprobado';
import { ActiveUserDto } from '../../auth/dto/active-user.dto';
import { SubmitLessonProgressDto } from './dto/submit-lesson-progress.dto';
import { RegisterActivityDto, TOLERANCIA_SEGUNDOS_VIDEO } from './dto/register-activity.dto';
import { CourseTrackingService } from '../tracking/course-tracking.service';
import { QuizQuestion, Slide } from '../content/interfaces/course-content.interface';
import { ARCHIVO_MATERIAL_REGEX } from '../materials/course-materials.constants';

const CALIFICACION_APROBATORIA_DEFAULT = 70;
export const PORCENTAJE_VIDEO_VISTO = 0.9;

type ModoAvance = 'libre' | 'video_completo' | 'aprobar_quiz' | 'video_y_quiz';

interface ProgresoLeccion {
    idLeccion: number;
    calificacionQuiz: unknown;
    fechaCompletado: Date | null;
    videoVisto?: boolean;
}

interface LeccionConVideo {
    urlVideo?: string | null;
    estatusVideo?: string | null;
}

// Lógica del lado del empleado (el "player"): ver sus cursos asignados, tomarlos y guardar su avance.
// Regla de seguridad: el quiz se califica aquí; las respuestas correctas nunca se mandan al abrir una lección.
@Injectable()
export class CourseLearningService {
    private readonly logger = new Logger(CourseLearningService.name);

    constructor(
        private readonly prismaService: PrismaService,
        private readonly trackingService: CourseTrackingService,
        @Optional() @Inject(EventEmitter2) private readonly eventos?: EventEmitter2,
    ) { }

    // HELPERS PRIVADOS

    private getTenantOrThrow(user: ActiveUserDto): number {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }
        return user.idTenant;
    }

    // Empleado ligado al usuario logueado dentro de la empresa (mismo patrón que work-shifts findMine)
    private async getEmployeeId(companyId: number, user: ActiveUserDto, idTenant: number): Promise<number> {
        const authUser = await this.prismaService.auth_user.findUnique({
            where: { id: user.id },
            include: {
                Empleados: {
                    where: { idEmpresa: companyId, idTenant },
                    select: { idEmpleado: true },
                    take: 1,
                },
            },
        });

        const idEmpleado = authUser?.Empleados?.[0]?.idEmpleado;
        if (!idEmpleado) {
            throw new NotFoundException('El usuario no tiene un empleado asociado en esta empresa.');
        }
        return idEmpleado;
    }

    // CursoSesiones no tiene idTenant: se valida con el curso base (CatCursos.idTenant), igual que en CourseContentService
    private isSameTenant(cursoTenant: number | null | undefined, idTenant: number): boolean {
        return cursoTenant == null || cursoTenant === idTenant;
    }

    // Inscripción del empleado a una sesión Online Asíncrono de su empresa y tenant
    async getParticipation(companyId: number, sessionId: number, user: ActiveUserDto) {
        const idTenant = this.getTenantOrThrow(user);
        const idEmpleado = await this.getEmployeeId(companyId, user, idTenant);

        const participacion = await this.prismaService.cursoParticipantes.findFirst({
            where: {
                idSesion: sessionId,
                idEmpleado,
                CursoSesiones: { idEmpresa: companyId, modalidad: 'online_asincrono' },
            },
            include: {
                CursoSesiones: {
                    include: {
                        CatCursos: {
                            select: { idTenant: true, Descripcion: true, calificacionAprobatoria: true },
                        },
                    },
                },
            },
        });

        if (!participacion || !this.isSameTenant(participacion.CursoSesiones.CatCursos?.idTenant, idTenant)) {
            throw new NotFoundException(`No tienes asignado el curso de la sesión #${sessionId}.`);
        }

        return { participacion, idTenant, idEmpleado };
    }

    async getContent(sessionId: number, idTenant: number) {
        return this.prismaService.cursoContenidos.findFirst({
            where: { idSesion: sessionId, idTenant, activo: true },
            include: {
                CursoModulos: {
                    orderBy: { orden: 'asc' },
                    include: { CursoLecciones: { orderBy: { orden: 'asc' } } },
                },
            },
        });
    }

    // El curso solo se puede tomar dentro del periodo y si la sesión no está cancelada ni finalizada
    // fechaFinPeriodo en null = periodo indeterminado: el curso no vence
    getAvailability(session: { estatus: string; fechaInicioPeriodo: Date; fechaFinPeriodo: Date | null }, ahora = new Date()) {
        const fecha = (d: Date) => d.toISOString().slice(0, 10);

        if (session.estatus === 'cancelado') return { disponible: false, motivo: 'La sesión fue cancelada.' };
        if (session.estatus === 'finalizado') return { disponible: false, motivo: 'La sesión ya finalizó.' };
        if (ahora < session.fechaInicioPeriodo) {
            return { disponible: false, motivo: `El curso estará disponible a partir del ${fecha(session.fechaInicioPeriodo)}.` };
        }
        if (session.fechaFinPeriodo && ahora > session.fechaFinPeriodo) {
            return { disponible: false, motivo: `El periodo del curso terminó el ${fecha(session.fechaFinPeriodo)}.` };
        }
        return { disponible: true, motivo: null };
    }

    private isSequential(modo: ModoAvance) {
        return modo !== 'libre';
    }

    private requiresPassing(modo: ModoAvance) {
        return modo === 'aprobar_quiz' || modo === 'video_y_quiz';
    }

    // Solo estos modos frenan la lección hasta ver el video, y solo si ya hay un video listo para reproducir.
    private exigeVideo(modo: ModoAvance) {
        return modo === 'video_completo' || modo === 'video_y_quiz';
    }

    private videoListo(leccion: LeccionConVideo) {
        return leccion.estatusVideo === 'listo' && !!leccion.urlVideo?.trim();
    }

    private requiereVideo(modo: ModoAvance, leccion: LeccionConVideo) {
        return this.exigeVideo(modo) && this.videoListo(leccion);
    }

    // Archivo propio → ruta de materiales del empleado. Enlace externo → se respeta. Si el video no está listo, null.
    private urlVideoReproducible(companyId: number, sessionId: number, leccion: LeccionConVideo): string | null {
        if (!this.videoListo(leccion)) return null;
        const valor = leccion.urlVideo!.trim();
        if (/^https?:\/\//i.test(valor)) return valor;

        const segmento = this.segmentoFinal(valor);
        if (ARCHIVO_MATERIAL_REGEX.test(segmento)) {
            return `companies/${companyId}/my-courses/${sessionId}/materials/${encodeURIComponent(segmento)}`;
        }
        return valor;
    }

    private segmentoFinal(valor: string) {
        const segmento = valor.split('?')[0].split('/').filter(Boolean).pop() ?? '';
        try {
            return decodeURIComponent(segmento);
        } catch {
            return segmento;
        }
    }

    private asQuiz(value: unknown): QuizQuestion[] {
        return Array.isArray(value) ? (value as QuizQuestion[]) : [];
    }

    private asSlides(value: unknown): Slide[] {
        return Array.isArray(value) ? (value as Slide[]) : [];
    }

    private toNumber(value: unknown): number | null {
        return value == null ? null : Number(value);
    }

    private round2(value: number) {
        return Math.round(value * 100) / 100;
    }

    // Lecciones en orden de curso (módulo por módulo) para saber cuál sigue y cuáles están bloqueadas
    private flattenLessons(contenido: NonNullable<Awaited<ReturnType<CourseLearningService['getContent']>>>) {
        return contenido.CursoModulos.flatMap((m) => m.CursoLecciones);
    }

    private getLockedIds(lessonIds: number[], progressMap: Map<number, ProgresoLeccion>, modo: ModoAvance) {
        const bloqueadas = new Set<number>();
        if (!this.isSequential(modo)) return bloqueadas;

        let anteriorCompletada = true;
        for (const idLeccion of lessonIds) {
            if (!anteriorCompletada) bloqueadas.add(idLeccion);
            anteriorCompletada = anteriorCompletada && !!progressMap.get(idLeccion)?.fechaCompletado;
        }
        return bloqueadas;
    }

    private buildProgressSummary(lessonIds: number[], progressMap: Map<number, ProgresoLeccion>) {
        const completadas = lessonIds.filter((id) => !!progressMap.get(id)?.fechaCompletado).length;
        const total = lessonIds.length;
        return {
            leccionesCompletadas: completadas,
            totalLecciones: total,
            porcentajeAvance: total > 0 ? Math.round((completadas / total) * 100) : 0,
        };
    }

    // MIS CURSOS
    // Cursos Online Asíncrono asignados al empleado logueado, con su avance
    async findMyCourses(companyId: number, user: ActiveUserDto) {
        const idTenant = this.getTenantOrThrow(user);
        const idEmpleado = await this.getEmployeeId(companyId, user, idTenant);

        const participaciones = await this.prismaService.cursoParticipantes.findMany({
            where: {
                idEmpleado,
                CursoSesiones: {
                    idEmpresa: companyId,
                    modalidad: 'online_asincrono',
                    estatus: { not: 'cancelado' },
                },
            },
            include: {
                CursoSesiones: {
                    include: {
                        CatCursos: { select: { idTenant: true, Descripcion: true, calificacionAprobatoria: true } },
                        CursoContenidos: {
                            select: {
                                idTenant: true,
                                activo: true,
                                CursoModulos: { select: { CursoLecciones: { select: { idLeccion: true } } } },
                            },
                        },
                    },
                },
                CursoLeccionProgresos: { select: { idLeccion: true, calificacionQuiz: true, fechaCompletado: true } },
            },
            orderBy: { CursoSesiones: { fechaInicioPeriodo: 'desc' } },
        });

        return participaciones
            .filter((p) => this.isSameTenant(p.CursoSesiones.CatCursos?.idTenant, idTenant))
            .map((p) => {
                const sesion = p.CursoSesiones;
                const contenido =
                    sesion.CursoContenidos && sesion.CursoContenidos.idTenant === idTenant && sesion.CursoContenidos.activo
                        ? sesion.CursoContenidos
                        : null;
                const lessonIds = contenido ? contenido.CursoModulos.flatMap((m) => m.CursoLecciones.map((l) => l.idLeccion)) : [];
                const progressMap = new Map(p.CursoLeccionProgresos.map((pr) => [pr.idLeccion, pr]));
                const { disponible, motivo } = this.getAvailability(sesion);

                return {
                    idSesion: sesion.idSesion,
                    idParticipante: p.idParticipante,
                    nombreCurso: sesion.CatCursos?.Descripcion || 'Sin Nombre',
                    fechaInicioPeriodo: sesion.fechaInicioPeriodo,
                    fechaFinPeriodo: sesion.fechaFinPeriodo,
                    estatusSesion: sesion.estatus,
                    disponible: disponible && !!contenido,
                    motivoNoDisponible: contenido ? motivo : 'El curso aún no tiene contenido.',
                    estatusAsignacion: p.estatusAsignacion,
                    calificacionFinal: this.toNumber(p.calificacionFinal),
                    calificacionAprobatoria: sesion.CatCursos?.calificacionAprobatoria ?? CALIFICACION_APROBATORIA_DEFAULT,
                    ...this.buildProgressSummary(lessonIds, progressMap),
                };
            });
    }

    // Modalidades con instructor y fechas definidas
    private readonly LIVE_MODALITIES: ('presencial' | 'online_sincrono')[] = ['presencial', 'online_sincrono'];

    // MIS CURSOS EN VIVO
    // Cursos presenciales o en línea en vivo asignados al empleado logueado, con resumen de sesiones
    async findMyLiveCourses(companyId: number, user: ActiveUserDto) {
        const idTenant = this.getTenantOrThrow(user);
        const idEmpleado = await this.getEmployeeId(companyId, user, idTenant);

        const participaciones = await this.prismaService.cursoParticipantes.findMany({
            where: {
                idEmpleado,
                CursoSesiones: {
                    idEmpresa: companyId,
                    modalidad: { in: this.LIVE_MODALITIES },
                    estatus: { not: 'cancelado' },
                },
            },
            include: {
                CursoSesiones: {
                    include: {
                        CatCursos: { select: { idTenant: true, Descripcion: true } },
                        // ASUMIDO: nombre de la relación y de los campos del instructor interno
                        Empleados: { select: { nombre: true, primerApellido: true, segundoApellido: true } },
                        CursoFechasClase: {
                            where: { estatus: { not: 'cancelada' } },
                            orderBy: { fechaHoraInicio: 'asc' },
                            select: {
                                idFechaClase: true,
                                fechaHoraInicio: true,
                                fechaHoraFin: true,
                                // Solo la asistencia de este empleado
                                CursoAsistencias: { where: { idEmpleado }, select: { idAsistencia: true } },
                            },
                        },
                    },
                },
            },
            orderBy: { CursoSesiones: { fechaInicioPeriodo: 'desc' } },
        });

        const ahora = new Date();

        return participaciones
            .filter((p) => this.isSameTenant(p.CursoSesiones.CatCursos?.idTenant, idTenant))
            .map((p) => {
                const sesion = p.CursoSesiones;
                const clases = sesion.CursoFechasClase;
                // Próxima clase: la primera que aún no termina (incluye la que está en curso)
                const proxima = clases.find((c) => c.fechaHoraFin >= ahora) ?? null;
                const asistidas = clases.filter((c) => c.CursoAsistencias.length > 0).length;

                const emp = sesion.Empleados;
                const instructor =
                    sesion.tipoInstructor === 'externo'
                        ? sesion.nombreInstructorExterno
                        : emp
                            ? [emp.nombre, emp.primerApellido, emp.segundoApellido].filter(Boolean).join(' ')
                            : null;

                return {
                    idSesion: sesion.idSesion,
                    idParticipante: p.idParticipante,
                    nombreCurso: sesion.CatCursos?.Descripcion || 'Sin Nombre',
                    // El front espera 'presencial' | 'en_linea_vivo'
                    modalidad: sesion.modalidad === 'presencial' ? 'presencial' : 'en_linea_vivo',
                    instructor: instructor || null,
                    totalSesiones: clases.length,
                    sesionesAsistidas: asistidas,
                    proximaSesion: proxima ? proxima.fechaHoraInicio : null,
                    fechaInicio: sesion.fechaInicioPeriodo,
                    fechaFin: sesion.fechaFinPeriodo,
                    estatusAsignacion: p.estatusAsignacion,
                };
            });
    }

    // TOMAR UN CURSO
    // Curso completo para el player. El quiz va SIN correctIndex ni explicación; las lecciones bloqueadas van sin contenido.
    async findMyCourse(companyId: number, sessionId: number, user: ActiveUserDto) {
        const { participacion, idTenant } = await this.getParticipation(companyId, sessionId, user);
        const sesion = participacion.CursoSesiones;
        const contenido = await this.getContent(sessionId, idTenant);
        const { disponible, motivo } = this.getAvailability(sesion);

        const base = {
            idSesion: sesion.idSesion,
            idParticipante: participacion.idParticipante,
            nombreCurso: sesion.CatCursos?.Descripcion || 'Sin Nombre',
            fechaInicioPeriodo: sesion.fechaInicioPeriodo,
            fechaFinPeriodo: sesion.fechaFinPeriodo,
            disponible: disponible && !!contenido,
            motivoNoDisponible: contenido ? motivo : 'El curso aún no tiene contenido.',
            calificacionAprobatoria: sesion.CatCursos?.calificacionAprobatoria ?? CALIFICACION_APROBATORIA_DEFAULT,
            estatusAsignacion: participacion.estatusAsignacion,
            calificacionFinal: this.toNumber(participacion.calificacionFinal),
        };

        if (!contenido) {
            return { ...base, tipoContenido: null, modoAvance: null, leccionesCompletadas: 0, totalLecciones: 0, porcentajeAvance: 0, contenido: null };
        }

        const modo = contenido.modoAvance as ModoAvance;
        const progresos = await this.prismaService.cursoLeccionProgresos.findMany({
            where: { idParticipante: participacion.idParticipante, idTenant },
            select: { idLeccion: true, calificacionQuiz: true, fechaCompletado: true, videoVisto: true },
        });
        const progressMap = new Map(progresos.map((p) => [p.idLeccion, p]));
        const lessonIds = this.flattenLessons(contenido).map((l) => l.idLeccion);
        const bloqueadas = this.getLockedIds(lessonIds, progressMap, modo);
        const estructura = (contenido.estructuraIa ?? {}) as any;

        return {
            ...base,
            tipoContenido: contenido.tipoContenido,
            modoAvance: modo,
            ...this.buildProgressSummary(lessonIds, progressMap),
            contenido: {
                descripcion: estructura.description || '',
                audiencia: estructura.targetAudience || '',
                nivel: estructura.level || '',
                modulos: contenido.CursoModulos.map((modulo) => ({
                    idCursoModulo: modulo.idCursoModulo,
                    titulo: modulo.titulo,
                    objetivo: modulo.objetivo,
                    orden: modulo.orden,
                    lecciones: modulo.CursoLecciones.map((leccion) => {
                        const bloqueada = bloqueadas.has(leccion.idLeccion);
                        const quiz = this.asQuiz(leccion.quiz);
                        const progreso = progressMap.get(leccion.idLeccion);
                        return {
                            idLeccion: leccion.idLeccion,
                            titulo: leccion.titulo,
                            objetivo: leccion.objetivo,
                            orden: leccion.orden,
                            bloqueada,
                            totalPreguntas: quiz.length,
                            slides: bloqueada ? [] : this.asSlides(leccion.slides),
                            // Solo pregunta y opciones: la respuesta correcta se queda en el servidor
                            quiz: bloqueada ? [] : quiz.map((q) => ({ question: q.question, options: q.options })),
                            materiales: bloqueada || !Array.isArray(leccion.materiales) ? [] : leccion.materiales,
                            urlVideo: this.urlVideoReproducible(companyId, sessionId, leccion),
                            requiereVideo: this.requiereVideo(modo, leccion),
                            progreso: {
                                completada: !!progreso?.fechaCompletado,
                                calificacionQuiz: this.toNumber(progreso?.calificacionQuiz),
                                fechaCompletado: progreso?.fechaCompletado ?? null,
                                videoVisto: !!progreso?.videoVisto,
                            },
                        };
                    }),
                })),
            },
        };
    }

    // Detalle de un curso presencial o en línea en vivo del empleado logueado, con la asistencia por clase
    async findMyLiveCourseById(companyId: number, sessionId: number, user: ActiveUserDto) {
        const idTenant = this.getTenantOrThrow(user);
        const idEmpleado = await this.getEmployeeId(companyId, user, idTenant);

        const participacion = await this.prismaService.cursoParticipantes.findFirst({
            where: {
                idSesion: sessionId,
                idEmpleado,
                CursoSesiones: {
                    idEmpresa: companyId,
                    modalidad: { in: this.LIVE_MODALITIES },
                    estatus: { not: 'cancelado' },
                },
            },
            include: {
                CursoSesiones: {
                    include: {
                        CatCursos: { select: { idTenant: true, Descripcion: true } },
                        Empleados: { select: { nombre: true, primerApellido: true, segundoApellido: true } },
                        CursoFechasClase: {
                            orderBy: { fechaHoraInicio: 'asc' },
                            include: {
                                // Solo la asistencia de este empleado
                                CursoAsistencias: { where: { idEmpleado }, select: { fechaHoraRegistro: true } },
                            },
                        },
                    },
                },
            },
        });

        if (!participacion || !this.isSameTenant(participacion.CursoSesiones.CatCursos?.idTenant, idTenant)) {
            throw new NotFoundException('El curso no está asignado a este empleado.');
        }

        const sesion = participacion.CursoSesiones;
        const clases = sesion.CursoFechasClase.map((c) => ({
            idFechaClase: c.idFechaClase,
            tituloClase: c.tituloClase,
            fechaHoraInicio: c.fechaHoraInicio,
            fechaHoraFin: c.fechaHoraFin,
            estatus: c.estatus,
            asistio: c.CursoAsistencias.length > 0,
            fechaHoraRegistro: c.CursoAsistencias[0]?.fechaHoraRegistro ?? null,
        }));

        // Las clases canceladas no cuentan para el porcentaje
        const clasesValidas = clases.filter((c) => c.estatus !== 'cancelada');
        const asistidas = clasesValidas.filter((c) => c.asistio).length;
        const porcentajeAsistencia = clasesValidas.length ? Math.round((asistidas / clasesValidas.length) * 100) : 0;

        const emp = sesion.Empleados;
        const instructor =
            sesion.tipoInstructor === 'externo'
                ? sesion.nombreInstructorExterno
                : emp
                    ? [emp.nombre, emp.primerApellido, emp.segundoApellido].filter(Boolean).join(' ')
                    : null;

        return {
            idSesion: sesion.idSesion,
            idParticipante: participacion.idParticipante,
            nombreCurso: sesion.CatCursos?.Descripcion || 'Sin Nombre',
            modalidad: sesion.modalidad === 'presencial' ? 'presencial' : 'en_linea_vivo',
            estatusSesion: sesion.estatus,
            tipoInstructor: sesion.tipoInstructor,
            instructor: instructor || null,
            empresaInstructorExterno: sesion.empresaInstructorExterno,
            ubicacionFisica: sesion.ubicacionFisica,
            linkReunion: sesion.linkReunion,
            fechaInicioPeriodo: sesion.fechaInicioPeriodo,
            fechaFinPeriodo: sesion.fechaFinPeriodo,
            porcentajeAsistenciaMinimo: this.toNumber(sesion.porcentajeAsistenciaMinimo),
            totalSesiones: clasesValidas.length,
            sesionesAsistidas: asistidas,
            porcentajeAsistencia,
            estatusAsignacion: participacion.estatusAsignacion,
            calificacionFinal: this.toNumber(participacion.calificacionFinal),
            clases,
        };
    }


    // GUARDAR AVANCE DE UNA LECCIÓN
    // Califica el quiz en el servidor, guarda el avance (se conserva la mejor calificación) y, si ya terminó
    // todas las lecciones, cierra la participación con calificacionFinal y estatus completado / reprobado.
    async submitLessonProgress(
        companyId: number,
        sessionId: number,
        lessonId: number,
        dto: SubmitLessonProgressDto,
        user: ActiveUserDto,
    ) {
        const { participacion, idTenant, idEmpleado } = await this.getParticipation(companyId, sessionId, user);
        const sesion = participacion.CursoSesiones;

        const { disponible, motivo } = this.getAvailability(sesion);
        if (!disponible) throw new BadRequestException(motivo);

        const contenido = await this.getContent(sessionId, idTenant);
        if (!contenido) throw new BadRequestException('El curso aún no tiene contenido.');
        if (contenido.tipoContenido === 'scorm') {
            throw new BadRequestException('El avance de un curso SCORM lo reporta el propio paquete.');
        }

        const lecciones = this.flattenLessons(contenido);
        const posicion = lecciones.findIndex((l) => l.idLeccion === lessonId);
        if (posicion === -1) {
            throw new NotFoundException(`La lección #${lessonId} no pertenece a este curso.`);
        }
        const leccion = lecciones[posicion];
        const lessonIds = lecciones.map((l) => l.idLeccion);
        const modo = contenido.modoAvance as ModoAvance;
        const aprobatoria = sesion.CatCursos?.calificacionAprobatoria ?? CALIFICACION_APROBATORIA_DEFAULT;

        const progresos = await this.prismaService.cursoLeccionProgresos.findMany({
            where: { idParticipante: participacion.idParticipante, idTenant },
            select: { idProgreso: true, idLeccion: true, calificacionQuiz: true, fechaCompletado: true, videoVisto: true },
        });
        const progressMap = new Map(progresos.map((p) => [p.idLeccion, p]));

        if (this.getLockedIds(lessonIds, progressMap, modo).has(lessonId)) {
            throw new BadRequestException('Primero completa la lección anterior para desbloquear esta.');
        }

        if (this.requiereVideo(modo, leccion) && !progressMap.get(lessonId)?.videoVisto) {
            throw new BadRequestException({
                code: 'VIDEO_PENDIENTE',
                message: 'Termina de ver el video para completar la lección.',
            });
        }

        // 1. Calificar el quiz (si la lección tiene)
        const quiz = this.asQuiz(leccion.quiz);
        const answers = dto.answers ?? [];
        let calificacion: number | null = null;
        let correctas: boolean[] = [];

        if (quiz.length > 0) {
            if (answers.length !== quiz.length) {
                throw new BadRequestException(`Debes responder las ${quiz.length} preguntas del quiz.`);
            }
            answers.forEach((respuesta, i) => {
                if (respuesta >= quiz[i].options.length) {
                    throw new BadRequestException(`La respuesta de la pregunta ${i + 1} no es una opción válida.`);
                }
            });
            correctas = quiz.map((q, i) => answers[i] === q.correctIndex);
            calificacion = this.round2((correctas.filter(Boolean).length / quiz.length) * 100);
        }

        const anterior = progressMap.get(lessonId);
        const calificacionAnterior = this.toNumber(anterior?.calificacionQuiz);
        const mejorCalificacion =
            calificacion == null ? null : Math.max(calificacion, calificacionAnterior ?? 0);
        const aprobada = calificacion == null || calificacion >= aprobatoria;
        const completada =
            !!anterior?.fechaCompletado ||
            calificacion == null ||
            !this.requiresPassing(modo) ||
            (mejorCalificacion ?? 0) >= aprobatoria;
        const ahora = new Date();

        // 2. Guardar el avance y recalcular la participación en una sola transacción
        const participante = { idTenant, idParticipante: participacion.idParticipante };

        const resultadoCurso = await this.prismaService.$transaction(async (tx) => {
            // Seguimiento: cuenta como actividad del empleado
            await this.trackingService.touchActivity(tx, participante, ahora);

            const guardado = await tx.cursoLeccionProgresos.upsert({
                where: {
                    idParticipante_idLeccion: { idParticipante: participacion.idParticipante, idLeccion: lessonId },
                },
                create: {
                    idTenant,
                    idParticipante: participacion.idParticipante,
                    idLeccion: lessonId,
                    calificacionQuiz: mejorCalificacion,
                    fechaCompletado: completada ? ahora : null,
                },
                update: {
                    calificacionQuiz: mejorCalificacion,
                    fechaCompletado: anterior?.fechaCompletado ?? (completada ? ahora : null),
                    actualizadoEn: ahora,
                },
                select: { idLeccion: true, calificacionQuiz: true, fechaCompletado: true },
            });
            progressMap.set(lessonId, { ...guardado, idProgreso: anterior?.idProgreso ?? 0, videoVisto: !!anterior?.videoVisto });

            // Seguimiento: se guarda CADA intento (no solo el mejor) y el momento en que completa la lección
            if (calificacion != null) {
                await this.trackingService.recordQuizAttempt(tx, participante, {
                    idLeccion: lessonId,
                    calificacion,
                    aprobado: aprobada,
                    respuestas: answers,
                    totalPreguntas: quiz.length,
                    respuestasCorrectas: correctas.filter(Boolean).length,
                    yaAprobadaAntes: calificacionAnterior != null && calificacionAnterior >= aprobatoria,
                    ahora,
                });
            }
            if (completada && !anterior?.fechaCompletado) {
                await this.trackingService.logEvent(tx, participante, 'completar_leccion', ahora, lessonId, {
                    calificacion: mejorCalificacion,
                });
            }

            const resumen = this.buildProgressSummary(lessonIds, progressMap);
            let estatusAsignacion = participacion.estatusAsignacion;
            let calificacionFinal = this.toNumber(participacion.calificacionFinal);
            let cambioEstatus = false;
            const terminado = resumen.leccionesCompletadas === resumen.totalLecciones && resumen.totalLecciones > 0;

            if (terminado) {
                // Promedio de la mejor calificación de cada lección con quiz (si ninguna tiene quiz, 100)
                const conQuiz = lecciones.filter((l) => this.asQuiz(l.quiz).length > 0);
                const suma = conQuiz.reduce((acc, l) => acc + (this.toNumber(progressMap.get(l.idLeccion)?.calificacionQuiz) ?? 0), 0);
                const nuevaFinal = conQuiz.length > 0 ? this.round2(suma / conQuiz.length) : 100;
                const nuevoEstatus = nuevaFinal >= aprobatoria ? 'completado' : 'reprobado';

                if (nuevaFinal !== calificacionFinal || nuevoEstatus !== estatusAsignacion) {
                    await tx.cursoParticipantes.update({
                        where: { idParticipante: participacion.idParticipante },
                        data: { calificacionFinal: nuevaFinal, estatusAsignacion: nuevoEstatus },
                    });

                    if (nuevoEstatus !== estatusAsignacion) {
                        await tx.historicoMovimientos.create({
                            data: {
                                idUsuario: user.id,
                                idEmpresa: companyId,
                                accion: 'UPDATE',
                                tablaOrigen: 'CursoParticipantes',
                                idRegistro: String(participacion.idParticipante),
                                descripcion: `${user.first_name} ${user.last_name} terminó el curso "${sesion.CatCursos?.Descripcion || ''}" (sesión #${sessionId}) con ${nuevaFinal}: ${nuevoEstatus}`,
                                fechaCreacion: ahora,
                            },
                        });
                    }
                    cambioEstatus = nuevoEstatus !== estatusAsignacion;
                    calificacionFinal = nuevaFinal;
                    estatusAsignacion = nuevoEstatus;
                }
            }

            if (terminado) {
                await this.trackingService.registerCourseEnd(tx, participante, ahora, {
                    calificacionFinal,
                    estatusAsignacion,
                });
            }

            return { ...resumen, terminado, estatusAsignacion, calificacionFinal, cambioEstatus };
        }, { timeout: 15000 });

        const { cambioEstatus, ...curso } = resultadoCurso;
        if (cambioEstatus) {
            this.logger.log(`Participante #${participacion.idParticipante} terminó la sesión #${sessionId}: ${curso.estatusAsignacion}`);
        }
        try {
            avisarCursoAprobado(this.eventos, {
                idTenant,
                idEmpresa: companyId,
                idEmpleado,
                idSesion: sessionId,
                curso: sesion.CatCursos?.Descripcion?.trim() || 'curso',
                calificacion: curso.calificacionFinal,
                anterior: participacion.estatusAsignacion,
                nuevo: curso.estatusAsignacion,
            });
        } catch {
            // El avance ya quedó guardado.
        }

        const siguiente = lecciones[posicion + 1] ?? null;

        return {
            idLeccion: lessonId,
            calificacion,
            mejorCalificacion,
            calificacionAprobatoria: aprobatoria,
            aprobada,
            leccionCompletada: completada,
            resultados: quiz.map((q, i) => ({
                correcta: correctas[i],
                ...(aprobada ? { correctIndex: q.correctIndex, explanation: q.explanation } : {}),
            })),
            siguienteLeccion: completada && siguiente ? { idLeccion: siguiente.idLeccion, titulo: siguiente.titulo } : null,
            curso,
        };
    }


    // SEGUIMIENTO DE ACTIVIDAD (PARA REPORTES)
    // El player avisa cuando abre una lección, cada 60 s mientras está visible (latido)
    // y cuánto del video lleva visto (video_progreso). El 90 % marca videoVisto.
    async registerActivity(companyId: number, sessionId: number, dto: RegisterActivityDto, user: ActiveUserDto) {
        const { participacion, idTenant } = await this.getParticipation(companyId, sessionId, user);
        const participante = { idTenant, idParticipante: participacion.idParticipante };
        const ahora = new Date();

        if (dto.tipo === 'latido') {
            await this.trackingService.touchActivity(this.prismaService, participante, ahora);
            return { registrado: true };
        }

        if (dto.tipo === 'video_progreso') {
            return this.registrarProgresoVideo(sessionId, dto, participante, ahora);
        }

        const contenido = await this.getContent(sessionId, idTenant);
        if (!contenido) throw new BadRequestException('El curso aún no tiene contenido.');

        const lessonIds = this.flattenLessons(contenido).map((l) => l.idLeccion);
        if (!lessonIds.includes(dto.idLeccion!)) {
            throw new NotFoundException(`La lección #${dto.idLeccion} no pertenece a este curso.`);
        }

        const progresos = await this.prismaService.cursoLeccionProgresos.findMany({
            where: { idParticipante: participacion.idParticipante, idTenant },
            select: { idLeccion: true, calificacionQuiz: true, fechaCompletado: true },
        });
        const progressMap = new Map(progresos.map((p) => [p.idLeccion, p]));
        if (this.getLockedIds(lessonIds, progressMap, contenido.modoAvance as ModoAvance).has(dto.idLeccion!)) {
            throw new BadRequestException('Primero completa la lección anterior para desbloquear esta.');
        }

        const yaCompletada = !!progressMap.get(dto.idLeccion!)?.fechaCompletado;
        await this.prismaService.$transaction((tx) =>
            this.trackingService.registerLessonOpen(tx, participante, dto.idLeccion!, yaCompletada, ahora),
        );
        return { registrado: true, repaso: yaCompletada };
    }

    // segundosVistos / duracionSegundos ≥ 90 % deja el video como visto. También cuenta como actividad.
    private async registrarProgresoVideo(
        sessionId: number,
        dto: RegisterActivityDto,
        participante: { idTenant: number; idParticipante: number },
        ahora: Date,
    ) {
        const datos = this.leerVideoProgreso(dto);
        const { idLeccion, segundosVistos, duracionSegundos } = datos;

        const contenido = await this.getContent(sessionId, participante.idTenant);
        if (!contenido) throw new BadRequestException('El curso aún no tiene contenido.');

        const lecciones = this.flattenLessons(contenido);
        if (!lecciones.some((l) => l.idLeccion === idLeccion)) {
            throw new NotFoundException(`La lección #${idLeccion} no pertenece a este curso.`);
        }

        const lessonIds = lecciones.map((l) => l.idLeccion);
        const progresos = await this.prismaService.cursoLeccionProgresos.findMany({
            where: { idParticipante: participante.idParticipante, idTenant: participante.idTenant },
            select: { idLeccion: true, calificacionQuiz: true, fechaCompletado: true, videoVisto: true },
        });
        const progressMap = new Map(progresos.map((p) => [p.idLeccion, p]));
        if (this.getLockedIds(lessonIds, progressMap, contenido.modoAvance as ModoAvance).has(idLeccion)) {
            throw new BadRequestException('Primero completa la lección anterior para desbloquear esta.');
        }

        const visto = duracionSegundos > 0 && segundosVistos / duracionSegundos >= PORCENTAJE_VIDEO_VISTO;
        await this.prismaService.$transaction(async (tx) => {
            await this.trackingService.touchActivity(tx, participante, ahora);
            if (!visto) return;
            await tx.cursoLeccionProgresos.upsert({
                where: {
                    idParticipante_idLeccion: { idParticipante: participante.idParticipante, idLeccion },
                },
                create: {
                    idTenant: participante.idTenant,
                    idParticipante: participante.idParticipante,
                    idLeccion,
                    videoVisto: true,
                },
                update: { videoVisto: true, actualizadoEn: ahora },
            });
        });

        return { registrado: true, videoVisto: !!progressMap.get(idLeccion)?.videoVisto || visto };
    }

    private leerVideoProgreso(dto: RegisterActivityDto): { idLeccion: number; segundosVistos: number; duracionSegundos: number } {
        const { idLeccion, segundosVistos, duracionSegundos } = dto;
        if (
            typeof idLeccion !== 'number' ||
            typeof segundosVistos !== 'number' ||
            typeof duracionSegundos !== 'number' ||
            !Number.isInteger(idLeccion) ||
            !Number.isInteger(segundosVistos) ||
            !Number.isInteger(duracionSegundos)
        ) {
            throw new BadRequestException('El avance del video requiere idLeccion, segundosVistos y duracionSegundos enteros.');
        }
        if (segundosVistos < 0 || duracionSegundos < 0) {
            throw new BadRequestException('Los segundos vistos y la duración deben ser enteros mayores o iguales a 0.');
        }
        if (segundosVistos > duracionSegundos + TOLERANCIA_SEGUNDOS_VIDEO) {
            throw new BadRequestException('Los segundos vistos no pueden superar la duración del video.');
        }
        return { idLeccion, segundosVistos, duracionSegundos };
    }

    // Nombre del empleado logueado para el saludo de Mis cursos
    async findMyProfile(companyId: number, user: ActiveUserDto) {
        const idTenant = this.getTenantOrThrow(user);
        const idEmpleado = await this.getEmployeeId(companyId, user, idTenant);
        const empleado = await this.prismaService.empleados.findUnique({
            where: { idEmpleado },
            select: { nombre: true, primerApellido: true },
        });
        const nombre = (empleado?.nombre || user.first_name || '').trim();
        const apellido = (empleado?.primerApellido || user.last_name || '').trim();
        return {
            idEmpleado,
            nombre,
            nombreCompleto: [nombre, apellido].filter(Boolean).join(' '),
        };
    }
}
