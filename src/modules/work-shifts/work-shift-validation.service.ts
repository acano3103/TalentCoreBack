import {
    BadRequestException,
    ConflictException,
    Injectable,
    InternalServerErrorException,
    NotFoundException,
} from '@nestjs/common';
import { Prisma } from 'generated/prisma/client';
import { PrismaService } from 'src/prisma/prisma.service';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { AttendanceEngineService } from '../attendance/engine/attendance-engine.service';
import { AttendanceTrackingConfigService } from '../config/attendance-config/attendance-config.service';
import { AttendanceModuleConfig } from '../config/attendance-config/interfaces/attendance-config.interface';
import {
    addLocalDays,
    diffMinutes,
    localDateString,
    localTimeToInstant,
} from '../attendance/utils/timezone.util';

const ZONA_DEFAULT = 'America/Mexico_City';
const ESTATUS_POR_VALIDAR = ['ABIERTA', 'INCOMPLETA'] as const;
const DIAS_POR_GETDAY = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

interface HorarioDia {
    horaEntrada: Date;
    horaSalida: Date;
    // Entrada del turno que termina el día, para detectar si cruza medianoche
    entradaUltimoTurno: Date;
    origen: 'CALENDARIO' | 'SEMANAL';
}

interface HorarioResuelto {
    horario: HorarioDia | null;
    descanso: boolean;
}

interface JornadaPorValidar {
    idJornada: number;
    idEmpleado: number;
    fecha: Date;
    horaEntradaReal: Date | null;
    horaInicioComidaReal: Date | null;
    horaFinComidaReal: Date | null;
}

interface EvaluacionCierre {
    salidaProgramada: Date | null;
    minutosEstimados: number | null;
    puedeCerrar: boolean;
    motivo: string | null;
}

@Injectable()
export class WorkShiftValidationService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly engine: AttendanceEngineService,
        private readonly attendanceConfig: AttendanceTrackingConfigService,
    ) { }

    // Jornadas con entrada y sin salida de días anteriores
    async findPending(user: ActiveUserDto, companyId: number, page: number, limit: number, search?: string) {
        const idTenant = this.tenantDe(user);
        const offset = (page - 1) * limit;
        const hoy = localDateString(new Date(), ZONA_DEFAULT);
        const texto = search?.trim();

        const searchFilter = texto
            ? Prisma.sql`
                AND (
                    ep.numeroEmpleado LIKE ${`%${texto}%`} OR
                    ep.nombre LIKE ${`%${texto}%`} OR
                    ep.primerApellido LIKE ${`%${texto}%`} OR
                    ep.segundoApellido LIKE ${`%${texto}%`}
                )`
            : Prisma.empty;

        const desde = Prisma.sql`
            FROM JornadasEmpleado j
            JOIN Empleados ep ON ep.idEmpleado = j.idEmpleado
            LEFT JOIN CatPuestos p ON p.idPuesto = ep.idPuesto
            WHERE j.idTenant = ${idTenant}
                AND j.idEmpresa = ${companyId}
                AND j.estatusJornada IN ('ABIERTA', 'INCOMPLETA')
                AND j.horaEntradaReal IS NOT NULL
                AND j.horaSalidaReal IS NULL
                AND j.fecha < ${hoy}
                ${searchFilter}
        `;

        const conteo = await this.prisma.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) AS total ${desde}`;
        const total = Number(conteo[0]?.total ?? 0);
        const totalPages = Math.ceil(total / limit) || 1;

        if (total === 0) {
            return { data: [], total, currentPage: page, totalPages };
        }

        const filas = await this.prisma.$queryRaw<any[]>`
            SELECT
                j.idJornada,
                j.idEmpleado,
                j.fecha,
                j.horaEntradaReal,
                j.horaInicioComidaReal,
                j.horaFinComidaReal,
                j.estatusJornada,
                ep.numeroEmpleado,
                TRIM(CONCAT(ep.nombre, ' ', ep.primerApellido, ' ', COALESCE(ep.segundoApellido, ''))) AS nombreCompleto,
                p.NombrePuesto AS puesto
            ${desde}
            ORDER BY j.fecha DESC, ep.primerApellido ASC, ep.nombre ASC
            LIMIT ${limit} OFFSET ${offset}
        `;

        const jornadas: (JornadaPorValidar & Record<string, any>)[] = filas.map((f) => ({
            ...f,
            idJornada: Number(f.idJornada),
            idEmpleado: Number(f.idEmpleado),
            fecha: new Date(f.fecha),
        }));

        const [horarios, zonas, config] = await Promise.all([
            this.resolverHorarios(jornadas),
            this.resolverZonas(jornadas.map((j) => j.idJornada)),
            this.attendanceConfig.getConfiguracionAsistencia(idTenant, companyId),
        ]);

        const data = jornadas.map((j) => {
            const fechaLocal = this.fechaLocal(j.fecha);
            const resuelto = horarios.get(`${j.idEmpleado}|${fechaLocal}`) ?? { horario: null, descanso: false };
            const zona = zonas.get(j.idJornada) ?? ZONA_DEFAULT;
            const evaluacion = this.evaluarCierre(j, resuelto, zona, config);

            return {
                idJornada: j.idJornada,
                idEmpleado: j.idEmpleado,
                numeroEmpleado: j.numeroEmpleado,
                nombreCompleto: j.nombreCompleto,
                puesto: j.puesto,
                fecha: fechaLocal,
                dia: DIAS_POR_GETDAY[j.fecha.getUTCDay()],
                estatus: j.estatusJornada,
                horaEntradaReal: j.horaEntradaReal,
                horario: resuelto.horario
                    ? {
                        horaEntrada: this.formatHoraTime(resuelto.horario.horaEntrada),
                        horaSalida: this.formatHoraTime(resuelto.horario.horaSalida),
                        origen: resuelto.horario.origen,
                    }
                    : null,
                salidaProgramada: evaluacion.salidaProgramada,
                minutosEstimados: evaluacion.minutosEstimados,
                puedeCerrar: evaluacion.puedeCerrar,
                motivoNoCierre: evaluacion.motivo,
            };
        });

        return { data, total, currentPage: page, totalPages };
    }

    // Cierra la jornada con la salida de su horario y recalcula con el motor
    async closeWithSchedule(user: ActiveUserDto, companyId: number, idJornada: number) {
        const idTenant = this.tenantDe(user);
        const jornada = await this.obtenerJornadaPorValidar(idTenant, companyId, idJornada);
        const fechaLocal = this.fechaLocal(jornada.fecha);

        const [horarios, zonas, config] = await Promise.all([
            this.resolverHorarios([jornada]),
            this.resolverZonas([idJornada]),
            this.attendanceConfig.getConfiguracionAsistencia(idTenant, companyId),
        ]);

        const resuelto = horarios.get(`${jornada.idEmpleado}|${fechaLocal}`) ?? { horario: null, descanso: false };
        const zona = zonas.get(idJornada) ?? ZONA_DEFAULT;
        const evaluacion = this.evaluarCierre(jornada, resuelto, zona, config);

        if (!evaluacion.puedeCerrar || !evaluacion.salidaProgramada) {
            throw new BadRequestException(evaluacion.motivo ?? 'No se puede cerrar la jornada con el horario.');
        }

        const salida = evaluacion.salidaProgramada;
        const horaSalidaTexto = this.formatHoraInstante(salida, zona);

        const final = await this.prisma.$transaction(async (tx) => {
            // CIERRE_AUTOMATICO es el único estatus que el motor respeta sin checada de salida
            const { count } = await tx.jornadasEmpleado.updateMany({
                where: { idJornada, estatusJornada: { in: [...ESTATUS_POR_VALIDAR] }, horaSalidaReal: null },
                data: { horaSalidaReal: salida, estatusJornada: 'CIERRE_AUTOMATICO' },
            });
            if (count === 0) {
                throw new ConflictException('La jornada ya no está pendiente de validar.');
            }

            await this.engine.recalcJornada(idJornada, tx);

            const actualizada = await tx.jornadasEmpleado.update({
                where: { idJornada },
                data: { revisada: true },
            });

            await tx.historicoMovimientos.create({
                data: this.bitacora(
                    user,
                    companyId,
                    idJornada,
                    `cerró la jornada del ${fechaLocal} con la salida de su horario (${horaSalidaTexto}).`,
                    {
                        accion: 'CIERRE_CON_HORARIO',
                        fecha: fechaLocal,
                        horaSalida: salida.toISOString(),
                        minutosTrabajados: actualizada.minutosTrabajados,
                    },
                ),
            });

            return actualizada;
        });

        return {
            message: `Jornada cerrada con salida a las ${horaSalidaTexto}.`,
            jornada: this.resumen(final),
        };
    }

    // Marca la jornada como falta completa
    async markAbsence(user: ActiveUserDto, companyId: number, idJornada: number) {
        const idTenant = this.tenantDe(user);
        const jornada = await this.obtenerJornadaPorValidar(idTenant, companyId, idJornada);
        const fechaLocal = this.fechaLocal(jornada.fecha);

        const final = await this.prisma.$transaction(async (tx) => {
            const { count } = await tx.jornadasEmpleado.updateMany({
                where: { idJornada, estatusJornada: { in: [...ESTATUS_POR_VALIDAR] }, horaSalidaReal: null },
                data: {
                    estatusJornada: 'FALTA',
                    minutosTrabajados: 0,
                    minutosRetardo: 0,
                    minutosExtraDobles: 0,
                    minutosExtraTriples: 0,
                    minutosComida: 0,
                    minutosComidaExcedidos: 0,
                    revisada: true,
                    fechaActualizacion: new Date(),
                },
            });
            if (count === 0) {
                throw new ConflictException('La jornada ya no está pendiente de validar.');
            }

            await tx.historicoMovimientos.create({
                data: this.bitacora(
                    user,
                    companyId,
                    idJornada,
                    `marcó como falta la jornada del ${fechaLocal}.`,
                    { accion: 'MARCAR_FALTA', fecha: fechaLocal },
                ),
            });

            return tx.jornadasEmpleado.findUniqueOrThrow({ where: { idJornada } });
        });

        return {
            message: 'Jornada marcada como falta.',
            jornada: this.resumen(final),
        };
    }

    // -------------------------------
    // Helpers
    // -------------------------------

    private async obtenerJornadaPorValidar(idTenant: number, companyId: number, idJornada: number) {
        const jornada = await this.prisma.jornadasEmpleado.findFirst({
            where: { idJornada, idTenant, idEmpresa: companyId },
        });

        if (!jornada) {
            throw new NotFoundException(`No se encontró la jornada ${idJornada}.`);
        }
        if (
            !(ESTATUS_POR_VALIDAR as readonly string[]).includes(jornada.estatusJornada) ||
            jornada.horaSalidaReal
        ) {
            throw new ConflictException('La jornada ya no está pendiente de validar.');
        }
        if (!jornada.horaEntradaReal) {
            throw new BadRequestException('La jornada no tiene entrada registrada.');
        }
        if (this.fechaLocal(jornada.fecha) >= localDateString(new Date(), ZONA_DEFAULT)) {
            throw new BadRequestException('Solo se pueden validar jornadas de días anteriores.');
        }

        return jornada;
    }

    // Misma prioridad que Jornadas: excepción del calendario y luego horario semanal
    private async resolverHorarios(jornadas: JornadaPorValidar[]): Promise<Map<string, HorarioResuelto>> {
        const resultado = new Map<string, HorarioResuelto>();
        if (!jornadas.length) return resultado;

        const idsEmpleado = [...new Set(jornadas.map((j) => j.idEmpleado))];
        const fechas = [...new Set(jornadas.map((j) => this.fechaLocal(j.fecha)))].map(
            (f) => new Date(`${f}T00:00:00.000Z`),
        );

        const [calendario, semanales] = await Promise.all([
            this.prisma.calendarioLaboralEmpleado.findMany({
                where: { idEmpleado: { in: idsEmpleado }, fecha: { in: fechas } },
                include: { DetalleCalendarioLaboralEmpleado: { orderBy: { numeroTurno: 'asc' } } },
            }),
            this.prisma.horariosEmpleado.findMany({
                where: { idEmpleado: { in: idsEmpleado }, HoraEntrada: { not: null }, HoraSalida: { not: null } },
                orderBy: { idHorario: 'asc' },
            }),
        ]);

        const calendarioPorClave = new Map(
            calendario.map((c) => [`${c.idEmpleado}|${this.fechaLocal(c.fecha)}`, c]),
        );

        for (const j of jornadas) {
            const fechaLocal = this.fechaLocal(j.fecha);
            const clave = `${j.idEmpleado}|${fechaLocal}`;
            const excepcion = calendarioPorClave.get(clave);

            if (excepcion?.tipoDia === 'DESCANSO') {
                resultado.set(clave, { horario: null, descanso: true });
                continue;
            }

            const turnos = excepcion?.DetalleCalendarioLaboralEmpleado ?? [];
            if (turnos.length) {
                const ultimo = turnos[turnos.length - 1];
                resultado.set(clave, {
                    descanso: false,
                    horario: {
                        horaEntrada: turnos[0].HoraEntrada,
                        horaSalida: ultimo.HoraSalida,
                        entradaUltimoTurno: ultimo.HoraEntrada,
                        origen: 'CALENDARIO',
                    },
                });
                continue;
            }

            const diaNombre = this.normalizarDia(DIAS_POR_GETDAY[j.fecha.getUTCDay()]);
            const semanal = semanales.find(
                (h) => h.idEmpleado === j.idEmpleado && this.normalizarDia(h.DiaSemana ?? '') === diaNombre,
            );

            resultado.set(clave, {
                descanso: false,
                horario: semanal
                    ? {
                        horaEntrada: semanal.HoraEntrada!,
                        horaSalida: semanal.HoraSalida!,
                        entradaUltimoTurno: semanal.HoraEntrada!,
                        origen: 'SEMANAL',
                    }
                    : null,
            });
        }

        return resultado;
    }

    // Zona de las checadas, igual que recalcJornada
    private async resolverZonas(idsJornada: number[]): Promise<Map<number, string>> {
        const registros = await this.prisma.registrosAsistencia.findMany({
            where: { idJornada: { in: idsJornada }, estatusProcesamiento: 'PROCESADO', zonaHoraria: { not: null } },
            orderBy: { fechaHoraRegistro: 'asc' },
            select: { idJornada: true, zonaHoraria: true },
        });

        const zonas = new Map<number, string>();
        for (const r of registros) {
            if (r.idJornada != null && r.zonaHoraria && !zonas.has(r.idJornada)) {
                zonas.set(r.idJornada, r.zonaHoraria);
            }
        }
        return zonas;
    }

    // Estimación con la misma regla de comida que recalcJornada
    private evaluarCierre(
        j: JornadaPorValidar,
        resuelto: HorarioResuelto,
        zona: string,
        config: AttendanceModuleConfig,
    ): EvaluacionCierre {
        const noCierra = (motivo: string, salidaProgramada: Date | null = null): EvaluacionCierre => ({
            salidaProgramada, minutosEstimados: null, puedeCerrar: false, motivo,
        });

        if (!j.horaEntradaReal) return noCierra('La jornada no tiene entrada registrada.');
        if (resuelto.descanso) return noCierra('Ese día estaba programado como descanso.');
        if (!resuelto.horario) return noCierra('El colaborador no tenía horario asignado para ese día.');

        const { horaSalida, entradaUltimoTurno } = resuelto.horario;
        const fechaLocal = this.fechaLocal(j.fecha);
        const cruzaMedianoche = this.minutosDelDia(horaSalida) <= this.minutosDelDia(entradaUltimoTurno);
        const salida = localTimeToInstant(
            cruzaMedianoche ? addLocalDays(fechaLocal, 1) : fechaLocal,
            horaSalida,
            zona,
        );

        if (salida.getTime() <= j.horaEntradaReal.getTime()) {
            return noCierra('La entrada es posterior a la salida de su horario.', salida);
        }

        let minutosComida = 0;
        if (j.horaInicioComidaReal && j.horaFinComidaReal) {
            minutosComida = diffMinutes(j.horaInicioComidaReal, j.horaFinComidaReal);
        } else if (config.comida.obligatorioChecarComida) {
            minutosComida = config.comida.tiempoComidaMinutos;
        }

        return {
            salidaProgramada: salida,
            minutosEstimados: Math.max(0, diffMinutes(j.horaEntradaReal, salida) - minutosComida),
            puedeCerrar: true,
            motivo: null,
        };
    }

    private bitacora(user: ActiveUserDto, companyId: number, idJornada: number, verbo: string, detalles: Record<string, unknown>) {
        return {
            idUsuario: user.id,
            idEmpresa: companyId,
            accion: 'ACTUALIZAR',
            tablaOrigen: 'JornadasEmpleado',
            idRegistro: String(idJornada),
            descripcion: `${user.first_name} ${user.last_name} ${verbo}`,
            detalles_json: detalles as Prisma.InputJsonValue,
            fechaCreacion: new Date(),
        };
    }

    private resumen(j: {
        idJornada: number;
        estatusJornada: string;
        horaSalidaReal: Date | null;
        minutosTrabajados: number;
        minutosComida: number;
        revisada: boolean;
    }) {
        return {
            idJornada: j.idJornada,
            estatusJornada: j.estatusJornada,
            horaSalidaReal: j.horaSalidaReal,
            minutosTrabajados: j.minutosTrabajados,
            minutosComida: j.minutosComida,
            revisada: j.revisada,
        };
    }

    private tenantDe(user: ActiveUserDto): number {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }
        return user.idTenant;
    }

    // @db.Date llega como medianoche UTC
    private fechaLocal(fecha: Date): string {
        return fecha.toISOString().slice(0, 10);
    }

    // @db.Time llega como 1970-01-01 en UTC
    private minutosDelDia(hora: Date): number {
        return hora.getUTCHours() * 60 + hora.getUTCMinutes();
    }

    private formatHoraTime(hora: Date): string {
        return `${String(hora.getUTCHours()).padStart(2, '0')}:${String(hora.getUTCMinutes()).padStart(2, '0')}`;
    }

    private formatHoraInstante(instante: Date, zona: string): string {
        return new Intl.DateTimeFormat('es-MX', {
            timeZone: zona,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).format(instante);
    }

    private normalizarDia(dia: string): string {
        return dia.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
    }
}
