import { BadRequestException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { ActiveUserDto, UserFullInfoDto } from '../auth/dto/active-user.dto';
import { PrismaService } from 'src/prisma/prisma.service';
import { VacanciesQueries } from './queries/vacancies.queries';
import { CreateRequisitionDto } from './dto/create-requisition.dto';
import { UsersService } from '../users/users.service';
import { NotificationDispatcher } from '../notifications/notification.dispatcher';
import { ConfigService } from '@nestjs/config';
import * as path from 'path';
import * as fs from 'fs';
import { calculatePercentage, getScoreTrafficLight } from './utils/formatters.util';
import { VacancyStatus } from './interfaces/vacancies.interface';
import { RecruitmentConfigService } from '../config/recruitment-config/recruitment-config.service';

@Injectable()
export class VacanciesService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly usersService: UsersService,
        private readonly notifications: NotificationDispatcher,
        private readonly configService: ConfigService,
        private readonly recruitmentConfigService: RecruitmentConfigService
    ) { }

    private readonly logger = new Logger(VacanciesService.name);

    // Obtener vacantes paginadas por empresa con filtros.
    async findAll(
        activeUser: ActiveUserDto,
        companyId: number,
        page: number,
        search: string,
        limit: number,
        siteId?: string,
        areaId?: string,
        status: string = 'ACTIVA',
    ) {
        try {
            const skip = (page - 1) * limit;

            let recruiterEmployeeId: number | null = null;

            // 1. Verificar si el usuario tiene el rol de reclutador.
            const userRoles = await this.prisma.$queryRaw<{ idRol: number }[]>`
                SELECT idRol
                FROM RelUsuarioRol
                WHERE idUsuario = ${activeUser.id}
                    AND activo = 1;
            `;

            const isReclutador = userRoles.some((role) => Number(role.idRol) === 4);

            // 2. Si es reclutador, obtener su idEmpleado.
            if (isReclutador) {
                const empleado = await this.prisma.$queryRaw<{ idEmpleado: number; }[]>`
                    SELECT e.idEmpleado
                    FROM Empleados e
                    INNER JOIN auth_user u
                        ON e.idUsuario = u.uuid
                    WHERE u.id = ${activeUser.id}
                        AND e.activo = 1
                    LIMIT 1;
                `;

                if (empleado.length > 0) recruiterEmployeeId = Number(empleado[0].idEmpleado);
            }

            // 3. Validar los filtros numéricos.
            const parsedSiteId = siteId && /^\d+$/.test(siteId) ? Number(siteId) : null;
            const parsedAreaId = areaId && /^\d+$/.test(areaId) ? Number(areaId) : null;

            // 4. Validar el estatus recibido.
            const validStatuses: VacancyStatus[] = ['ACTIVA', 'CERRADA', 'CANCELADA', 'TODAS'];
            const normalizedStatus = validStatuses.includes(status as VacancyStatus) ? status : 'ACTIVA';

            // 5. Ejecutar consulta y conteo con exactamente los mismos filtros.
            const [rows, total] = await Promise.all([
                VacanciesQueries.getPaginatedActiveVacancies(
                    this.prisma,
                    activeUser.idTenant,
                    companyId,
                    skip,
                    limit,
                    search,
                    recruiterEmployeeId,
                    parsedSiteId,
                    parsedAreaId,
                    normalizedStatus,
                ),
                VacanciesQueries.countActiveVacancies(
                    this.prisma,
                    activeUser.idTenant,
                    companyId,
                    search,
                    recruiterEmployeeId,
                    parsedSiteId,
                    parsedAreaId,
                    normalizedStatus,
                ),
            ]);

            // 6. Mapear resultados para el frontend.
            const vacantes = rows.map((v) => ({
                idVacante: typeof v.idVacante === 'bigint' ? Number(v.idVacante) : v.idVacante,
                idEstatusVacante: Number(v.idEstatusVacante),
                idPuesto: typeof v.idPuesto === 'bigint' ? Number(v.idPuesto) : v.idPuesto,
                NombrePuesto: v.NombrePuesto,
                DescripcionPuesto: v.DescripcionPuesto,
                NumeroVacantes: v.numeroVacantes ? Number(v.numeroVacantes) : 1,
                SalarioMinimo: v.SalarioMinimo ? String(v.SalarioMinimo) : null,
                SalarioMaximo: v.SalarioMaximo ? String(v.SalarioMaximo) : null,
                Area: v.Area,
                TipoPuesto: v.TipoPuesto,
                TipoContratacion: v.TipoContratacion,
                Site: v.Site,
                idReclutadorAsignado: v.idReclutadorAsignado ? Number(v.idReclutadorAsignado) : null,
                reclutadorAsignado: v.reclutadorAsignado || null,
                TotalCVs: v.TotalCVs ? Number(v.TotalCVs) : 0,
                TotalAprobados: v.TotalAprobados ? Number(v.TotalAprobados) : 0,
                TotalRechazados: v.TotalRechazado ? Number(v.TotalRechazados) : 0,
            }));

            return {
                data: vacantes,
                total,
                currentPage: page,
                totalPages: Math.ceil(total / limit),
            };
        } catch (error) {
            this.logger.error('Error al obtener vacantes paginadas:', error);
            throw new InternalServerErrorException('Error al procesar las vacantes');
        }
    }

    // async createTestVacancy() {
    //     const company = await this.prisma.catEmpresas.findFirst();
    //     if (!company) return { success: false, error: "No company found" };

    //     const position = await this.prisma.catPuestos.findFirst({ where: { idEmpresa: company.idEmpresa } });
    //     if (!position) return { success: false, error: "No position found" };

    //     const site = await this.prisma.catSites.findFirst();
    //     const user = await this.prisma.auth_user.findFirst();

    //     const idSite = site?.idSite || 'NULL';
    //     const idUsuario = user?.id || 'NULL';

    //     await this.prisma.$executeRawUnsafe(`
    //         INSERT INTO Vacantes (idEmpresa, idPuesto, idSite, idEstatusVacante, idEstatus, numeroVacantes, SalarioMinimo, SalarioMaximo, Motivo, idUsuarioCreador, InformacionExtra, comentarios, fechaCreacion, fechaActualizacion)
    //         VALUES (${company.idEmpresa}, ${position.idPuesto}, ${idSite}, 2, 2, 5, 15000, 25000, 'TEST_VACANTE_GLOBAL', ${idUsuario}, 'Esta es una vacante de prueba creada para validar el diseño de la UI del detalle de la vacante sin restricciones de rol.', 'Vacante global visible para todos los roles.', NOW(), NOW())
    //     `);

    //     return { success: true, message: "Test vacancy created successfully" };
    // }

    // async findActiveVacancies(companyId: number, activeUser: ActiveUserDto) {
    //     let rbacFilter = '';
    //     const user: UserFullInfoDto = await this.usersService.getUserFullInfo(activeUser.id)
    //     const roles = user?.roles || [];

    //     const authUser = await this.prisma.auth_user.findUnique({
    //         where: { id: activeUser.id },
    //         select: { uuid: true }
    //     });

    //     if (authUser?.uuid) {
    //         const empleado = await this.prisma.empleados.findFirst({
    //             where: { idUsuario: authUser.uuid }
    //         });

    //         let areaId: number | null | undefined = null;
    //         if (empleado?.idPuesto) {
    //             const puesto = await this.prisma.catPuestos.findUnique({ where: { idPuesto: empleado.idPuesto } });
    //             areaId = puesto?.idArea;
    //         }

    //         if (roles.includes('MANAGER') && areaId) {
    //             rbacFilter = `AND p.idArea = ${areaId}`;
    //         } else if (roles.includes('RECLUTADOR') && empleado?.idEmpleado) {
    //             rbacFilter = `AND v.idReclutadorAsignado = ${empleado.idEmpleado}`;
    //         }
    //     }

    //     const query = `
    //         SELECT v.*, p.NombrePuesto, s.Descripcion as siteName
    //         FROM Vacantes v
    //         JOIN CatPuestos p ON v.idPuesto = p.idPuesto
    //         LEFT JOIN CatSites s ON p.idSite = s.idSite
    //         WHERE v.idEmpresa = ${companyId} 
    //           AND v.idEstatusVacante = 2
    //           AND (
    //               (1=1 ${rbacFilter})
    //               OR v.Motivo = 'TEST_VACANTE_GLOBAL'
    //           )
    //     `;

    //     const vacancies = await this.prisma.$queryRawUnsafe(query);
    //     return {
    //         data: vacancies,
    //         total: Array.isArray(vacancies) ? vacancies.length : 0
    //     };
    // }

    async findOneVacancy(companyId: number, vacancyId: number) {
        const rows: any[] = await this.prisma.$queryRawUnsafe(`
            SELECT
                v.*,
                p.NombrePuesto,
                p.DescripcionPuesto,
                a.Descripcion AS areaNombre,
                s.Descripcion AS siteName,
                ev.descripcion AS estatusNombre,
                tp.descripcion AS tipoPublicacionNombre,
                CONCAT(u.first_name, ' ', u.last_name) AS creadorNombre,
                CONCAT(ej.nombre, ' ', IFNULL(ej.primerApellido,'')) AS jefeNombre,
                CONCAT(er.nombre, ' ', IFNULL(er.primerApellido,'')) AS reclutadorNombre,
                (SELECT COUNT(*) FROM Entrevistas e WHERE e.idVacante = v.idVacante) AS totalEntrevistas,
                (SELECT COUNT(*) FROM Postulaciones po WHERE po.idVacante = v.idVacante) AS totalPostulantes
            FROM Vacantes v
            JOIN CatPuestos p ON v.idPuesto = p.idPuesto
            LEFT JOIN CatAreas a ON p.idArea = a.idArea
            LEFT JOIN CatSites s ON v.idSite = s.idSite
            LEFT JOIN CatEstatusVacante ev ON v.idEstatusVacante = ev.idEstatusVacante
            LEFT JOIN CatTiposPublicacion tp ON v.idTipoPublicacion = tp.idTipoPublicacion
            LEFT JOIN auth_user u ON v.idUsuarioCreador = u.id
            LEFT JOIN Empleados ej ON v.idJefeInmediato = ej.idEmpleado
            LEFT JOIN Empleados er ON v.idReclutadorAsignado = er.idEmpleado
            WHERE v.idVacante = ${vacancyId} AND v.idEmpresa = ${companyId}
            LIMIT 1
        `);

        if (!rows || rows.length === 0) throw new NotFoundException('Vacante no encontrada');

        const v = rows[0];
        return {
            data: {
                idVacante: typeof v.idVacante === 'bigint' ? Number(v.idVacante) : v.idVacante,
                idPuesto: v.idPuesto,
                nombrePuesto: v.NombrePuesto,
                descripcionPuesto: v.DescripcionPuesto || null,
                area: v.areaNombre || null,
                site: v.siteName || null,
                estatus: v.estatusNombre || null,
                idEstatusVacante: v.idEstatusVacante,
                tipoPublicacion: v.tipoPublicacionNombre || null,
                motivo: v.Motivo || null,
                informacionExtra: v.InformacionExtra || null,
                comentarios: v.comentarios || null,
                numeroVacantes: v.numeroVacantes,
                salarioMinimo: v.SalarioMinimo ? String(v.SalarioMinimo) : null,
                salarioMaximo: v.SalarioMaximo ? String(v.SalarioMaximo) : null,
                creador: v.creadorNombre || null,
                jefeInmediato: v.jefeNombre || null,
                reclutador: v.reclutadorNombre || null,
                fechaCreacion: v.fechaCreacion,
                fechaActualizacion: v.fechaActualizacion,
                totalEntrevistas: typeof v.totalEntrevistas === 'bigint' ? Number(v.totalEntrevistas) : (v.totalEntrevistas || 0),
                totalPostulantes: typeof v.totalPostulantes === 'bigint' ? Number(v.totalPostulantes) : (v.totalPostulantes || 0),
            }
        };
    }

    async getVacancyPostulantsSummary(companyId: number, vacancyId: number) {
        try {
            const rows = await VacanciesQueries.getVacancyPostulantsSummary(this.prisma, companyId, Number(vacancyId)) as any[];

            const postulantes = rows.map((p) => {
                const hasAiProfile = p.score_global !== null && p.score_global !== undefined;

                let indices = p.indices ? (typeof p.indices === 'string' ? JSON.parse(p.indices) : p.indices) : {};
                if (hasAiProfile && indices && Object.keys(indices).length > 0) {
                    indices['indice_ajuste_tecnico'] = calculatePercentage(indices['indice_ajuste_tecnico']);
                    indices['indice_ajuste_competencial'] = calculatePercentage(indices['indice_ajuste_competencial']);
                }

                let categorias = p.detalle_por_categoria
                    ? (typeof p.detalle_por_categoria === 'string' ? JSON.parse(p.detalle_por_categoria) : p.detalle_por_categoria)
                    : [];

                if (hasAiProfile && Array.isArray(categorias)) {
                    categorias = categorias.map((c: any) => {
                        const { peso, justificacion, score_ponderado, ...rest } = c;
                        return {
                            ...rest,
                            porcentaje_cumplimiento: calculatePercentage(c.porcentaje_cumplimiento),
                        };
                    });
                }

                return {
                    ...p,
                    idPostulacion: typeof p.idPostulacion === 'bigint' ? Number(p.idPostulacion) : p.idPostulacion,
                    score_global: hasAiProfile ? Number(p.score_global) : null,
                    estado_proceso: p.estado_proceso || 'Pendiente de evaluación',
                    indices: hasAiProfile ? indices : null,
                    detalle_por_categoria: hasAiProfile ? categorias : [],
                    rutaCV: p.rutaCV,
                    semaforo_global: hasAiProfile ? getScoreTrafficLight(Number(p.score_global)) : 'sin_evaluar',
                    hasAiProfile, // Flag para que el frontend distinga si muestra el dashboard o solo el visor tradicional de CV
                };
            });

            return { postulantes };

        } catch (error) {
            console.error('Error en servicio:', error);
            throw new InternalServerErrorException('Error al procesar postulantes');
        }
    }

    async closeOrCancelVacancy(activeUser: ActiveUserDto, companyId: number, vacancyId: number, status: "CERRADA" | "CANCELADA") {
        try {
            const vacancy = await this.prisma.vacantes.findUnique({
                where: {
                    idVacante: vacancyId,
                    idTenant: activeUser.idTenant,
                    idEmpresa: companyId
                }
            });

            if (!vacancy) throw new NotFoundException('Vacante no encontrada');

            const fechaCierre = new Date();

            await this.prisma.$transaction(async (tx) => {
                await Promise.all([
                    // Actualizamos el estatus de la vacante
                    tx.vacantes.update({
                        where: { idVacante: vacancyId },
                        data: {
                            idEstatusVacante: status === "CERRADA" ? 7 : 8,
                            fechaCierre,
                            fechaActualizacion: new Date()
                        }
                    }),
                    // Registramos el moviemiento en el historico
                    tx.historicoMovimientos.create({
                        data: {
                            idUsuario: activeUser.id,
                            idEmpresa: companyId,
                            accion: 'EDITAR',
                            tablaOrigen: 'Vacantes',
                            idRegistro: String(vacancyId),
                            descripcion: `Vacante ${status} correctamente`,
                            fechaCreacion: new Date()
                        }
                    })
                ])
            })

            return { message: "Vacante " + status + " correctamente" };
        } catch (error) {
            console.error('Error en servicio:', error);
            throw new InternalServerErrorException('Error al cerrar o cancelar vacante');
        }
    }

    // Función para obtener vacantes públicas para la bolsa de trabajo
    async findPublicActiveVacancies(
        companyId: number,
        locationId: number | null,
        areaId: number | null,
        minSalary: number | null,
        maxSalary: number | null,
    ) {
        const vacancies = await VacanciesQueries.getPublicActiveVacancies(
            this.prisma,
            companyId,
            locationId,
            areaId,
            minSalary,
            maxSalary,
        );

        const serialized = vacancies.map((v: any) => ({
            idVacante: typeof v.idVacante === 'bigint' ? Number(v.idVacante) : v.idVacante,
            salarioMinimo: v.SalarioMinimo ? String(v.SalarioMinimo) : null,
            salarioMaximo: v.SalarioMaximo ? String(v.SalarioMaximo) : null,
            fechaCreacion: v.fechaCreacion,
            motivo: v.Motivo || null,
            informacionExtra: v.InformacionExtra || null,
            nombrePuesto: v.NombrePuesto,
            descripcionPuesto: v.DescripcionPuesto || null,
            disponibilidadViajar: v.DisponibilidadViajar ?? false,
            areaName: v.areaName || null,
            modalityName: v.modalityName || null,
            siteName: v.siteName || null,
            contractTypeName: v.contractTypeName || null,
            tipoPublicacionName: v.tipoPublicacionName || null,
            empresaName: v.empresaName || null,
        }));

        return {
            data: serialized,
            total: serialized.length,
        };
    }

    // Obtener vacante activa pública por ID para la bolsa de trabajo
    async findPublicActiveVacancyById(companyId: number, vacancyId: number) {
        const vacancy = await VacanciesQueries.getPublicActiveVacancyById(
            this.prisma,
            companyId,
            vacancyId,
        );

        if (!vacancy) {
            throw new NotFoundException(`La vacante con ID ${vacancyId} no fue encontrada o no está disponible.`);
        }

        const serialized = {
            idVacante: typeof vacancy.idVacante === 'bigint' ? Number(vacancy.idVacante) : vacancy.idVacante,
            salarioMinimo: vacancy.SalarioMinimo ? String(vacancy.SalarioMinimo) : null,
            salarioMaximo: vacancy.SalarioMaximo ? String(vacancy.SalarioMaximo) : null,
            fechaCreacion: vacancy.fechaCreacion,
            motivo: vacancy.Motivo || null,
            informacionExtra: vacancy.InformacionExtra || null,
            nombrePuesto: vacancy.NombrePuesto,
            descripcionPuesto: vacancy.DescripcionPuesto || null,
            disponibilidadViajar: vacancy.DisponibilidadViajar ?? false,
            areaName: vacancy.areaName || null,
            modalityName: vacancy.modalityName || null,
            siteName: vacancy.siteName || null,
            contractTypeName: vacancy.contractTypeName || null,
            tipoPublicacionName: vacancy.tipoPublicacionName || null,
            companyId: vacancy.companyId || null,
            empresaName: vacancy.empresaName || null,
        };

        return { data: serialized };
    }

    async findAllRequisitions(
        activeUser: ActiveUserDto,
        companyId: number,
        page: number,
        search: string,
        limit: number
    ) {

        // Obtener todos los roles activos del usuario
        // correspondientes a su tenant.
        const userRoles = await this.prisma.$queryRaw<{ descripcion: string }[]>`
        SELECT cr.descripcion
        FROM RelUsuarioRol rur
        INNER JOIN CatRoles cr
            ON cr.idRol = rur.idRol
        WHERE
            rur.idUsuario = ${activeUser.id}
            AND rur.activo = 1
            AND cr.activo = 1
            AND cr.idTenant = ${activeUser.idTenant}
    `;

        if (!userRoles.length) {
            throw new NotFoundException(
                'El usuario no cuenta con un rol asignado en el sistema.'
            );
        }

        const normalizedRoles = userRoles.map(role =>
            role.descripcion.trim().toLowerCase()
        );

        // Prioridad de permisos:
        // RH > Manager > cualquier otro rol.
        let roleName: string | null = null;

        if (normalizedRoles.includes('rh')) {
            roleName = 'RH';
        } else if (normalizedRoles.includes('manager')) {
            roleName = 'Manager';
        }

        const skip = (page - 1) * limit;

        const [requisitions, total] = await Promise.all([
            VacanciesQueries.getPaginatedRequisitions(
                this.prisma,
                activeUser.idTenant,
                companyId,
                activeUser.id,
                roleName,
                skip,
                limit,
                search
            ),

            VacanciesQueries.countRequisitions(
                this.prisma,
                activeUser.idTenant,
                companyId,
                activeUser.id,
                roleName,
                search
            )
        ]);

        return {
            data: requisitions,
            total,
            currentPage: page,
            totalPages: Math.ceil(total / limit)
        };
    }


    async findRequisitionById(
        activeUser: ActiveUserDto,
        companyId: number,
        requisitionId: number
    ) {
        // Obtener la requisición / vacante
        const requisition = await this.prisma.vacantes.findUnique({
            where: {
                idVacante: requisitionId,
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
            },
        });

        if (!requisition) {
            throw new NotFoundException(
                'La requisición no existe o no pertenece a tu empresa'
            );
        }

        // Obtener las descripciones de los roles activos del usuario en el tenant actual
        const userRoles = await this.prisma.$queryRaw<{ descripcion: string }[]>`
            SELECT r.descripcion
            FROM RelUsuarioRol rur
            INNER JOIN CatRoles r ON r.idRol = rur.idRol
            WHERE rur.idUsuario = ${activeUser.id}
                AND rur.activo = 1
                AND r.activo = 1
                AND r.idTenant = ${activeUser.idTenant}
        `;

        if (!userRoles.length) {
            throw new NotFoundException(
                'Rol de usuario no encontrado o inactivo'
            );
        }

        const normalizedRoles = userRoles.map((r) =>
            String(r.descripcion || '').trim().toUpperCase()
        );

        const isHumanResources = normalizedRoles.includes('RH');
        const isRecruiter = normalizedRoles.includes('RECLUTADOR');
        const hasEmergencyApprovalRole = isHumanResources || isRecruiter;

        let canApproveOrReject = false;
        let userContextRole = 'VIEWER';

        const status = requisition.idEstatusVacante;

        // --- PRIORIDAD GLOBAL: RH o Reclutador pueden aprobar de emergencia sin importar el estatus ---
        if (hasEmergencyApprovalRole) {
            canApproveOrReject = true;
            userContextRole = isHumanResources ? 'RECURSOS_HUMANOS' : 'RECLUTADOR';
        }
        // --- ESCENARIO 1: Pendiente de Manager (Estatus 1) para otros roles ---
        else if (status === 1) {
            const creadorUser = await this.prisma.auth_user.findUnique({
                where: {
                    id: requisition.idUsuarioCreador,
                },
            });

            if (creadorUser) {
                // Buscamos quién es el jefe inmediato del creador
                const bossResult = await this.prisma.$queryRaw<any[]>`
                SELECT u.uuid
                FROM Empleados creador
                JOIN Empleados jefe
                    ON creador.idJefeInmediato = jefe.idEmpleado
                JOIN auth_user u
                    ON jefe.idUsuario = u.uuid
                WHERE creador.idUsuario = ${creadorUser.uuid}
                    AND creador.idEmpresa = ${companyId}
                    AND jefe.activo = 1
                    AND u.is_active = 1
            `;

                // Si el usuario conectado es el jefe inmediato
                if (
                    bossResult &&
                    bossResult.length > 0 &&
                    bossResult[0].uuid === activeUser.uuid
                ) {
                    canApproveOrReject = true;
                    userContextRole = 'JEFE_INMEDIATO';
                }
                // Si es el creador de la requisición
                else if (requisition.idUsuarioCreador === activeUser.id) {
                    userContextRole = 'CREADOR';
                }
            }
        }

        // Obtener reclutadores disponibles de la empresa (validando rol por nombre y tenant)
        const recluiters = await this.prisma.$queryRaw<any[]>`
        SELECT DISTINCT
            e.idEmpleado,
            CONCAT(e.nombre, ' ', e.primerApellido, ' ', e.segundoApellido) AS nombre,
            cp.NombrePuesto
        FROM Empleados e
        JOIN auth_user u
            ON e.idUsuario = u.uuid
        JOIN RelUsuarioRol rur
            ON u.id = rur.idUsuario
        JOIN CatRoles r
            ON r.idRol = rur.idRol
        JOIN CatPuestos cp
            ON cp.idPuesto = e.idPuesto
        WHERE e.activo = 1
            AND u.is_active = 1
            AND rur.activo = 1
            AND r.activo = 1
            AND cp.aprobada = true
            AND cp.pendiente = false
            AND UPPER(TRIM(r.descripcion)) = 'RECLUTADOR'
            AND r.idTenant = ${activeUser.idTenant}
            AND e.idEmpresa = ${companyId}
    `;

        return {
            requisition,
            permissions: {
                canApproveOrReject,
                userContextRole,
            },
            recluiters,
        };
    }

    async findAllowedPositions(activeUser: ActiveUserDto, companyId: number) {
        const userAuth = await this.prisma.auth_user.findUnique({
            where: {
                id: activeUser.id
            },
            include: {
                Empleados: {
                    where: {
                        idTenant: activeUser.idTenant,
                        idEmpresa: companyId,
                        activo: true
                    }
                }
            }
        });

        if (!userAuth) throw new NotFoundException('Usuario de autenticación no encontrado.');

        const empleado = userAuth.Empleados?.[0];
        if (!empleado || !empleado.idPuesto) {
            throw new ForbiddenException('El usuario actual no tiene un perfil de empleado activo asignado.');
        }

        const idPuestoDelJefe = empleado.idPuesto;

        // Traemos TODOS los puestos activos de la empresa para procesar la jerarquía en memoria
        const allPositions = await this.prisma.catPuestos.findMany({
            where: {
                idEmpresa: companyId,
                idTenant: activeUser.idTenant,
                Activo: true,
                aprobada: true,
                pendiente: false
            },
            select: {
                idPuesto: true,
                NombrePuesto: true,
                DescripcionPuesto: true,
                idJefeInmediato: true
            }
        });

        // Función recursiva interna para recolectar todos los puestos descendientes
        const allowedPositions: typeof allPositions = [];

        const getDescendants = (parentId: number) => {
            const children = allPositions.filter(pos => pos.idJefeInmediato === parentId);

            for (const child of children) {
                allowedPositions.push(child);
                getDescendants(child.idPuesto);
            }
        };

        // Ejecutamos la recursión partiendo desde el puesto del usuario logueado
        getDescendants(idPuestoDelJefe);
        allowedPositions.sort((a, b) => a.NombrePuesto.localeCompare(b.NombrePuesto));

        return allowedPositions;
    }

    async findAllowedLocations(activeUser: ActiveUserDto, companyId: number) {
        const userSites = await this.prisma.relUsuarioSite.findMany({
            where: {
                idUsuario: activeUser.id,
                activo: true,
                CatSites: {
                    idTenant: activeUser.idTenant,
                    idEmpresa: companyId,
                    Activo: true
                }
            },
            select: {
                CatSites: {
                    select: {
                        idSite: true,
                        Descripcion: true,
                        EsPrincipal: true
                    }
                }
            },
            orderBy: {
                CatSites: {
                    Descripcion: 'asc'
                }
            }
        });

        return userSites
            .filter(us => us.CatSites !== null)
            .map(us => ({
                idSite: us.CatSites!.idSite,
                Descripcion: us.CatSites!.Descripcion,
                EsPrincipal: us.CatSites!.EsPrincipal
            }));
    }

    async findRequisitionCatalogs(activeUser: ActiveUserDto, companyId: number, positionId: number) {
        // Obtener los tipos de publicación activos
        const publicationTypes = await this.prisma.catTiposPublicacion.findMany({
            where: { activo: true }
        });

        // Obtener el puesto seleccionado para extraer su puesto jefe estructural (idJefeInmediato)
        const selectedPosition = await this.prisma.catPuestos.findUnique({
            where: { idPuesto: positionId, idEmpresa: companyId, idTenant: activeUser.idTenant },
            select: { idJefeInmediato: true }
        });

        // Si el puesto no existe o no tiene un puesto superior configurado (es la cabeza del organigrama)
        if (!selectedPosition || !selectedPosition.idJefeInmediato) {
            return {
                publicationTypes,
                immediateBosses: []
            };
        }

        // Obtener los empleados activos que ocupan físicamente el puesto superior dentro de la empresa
        const employees = await this.prisma.empleados.findMany({
            where: {
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
                idPuesto: selectedPosition.idJefeInmediato,
                activo: true
            },
            select: {
                idEmpleado: true,
                nombre: true,
                primerApellido: true,
                segundoApellido: true,
                CatPuestos: {
                    select: {
                        NombrePuesto: true
                    }
                }
            }
        });

        // Mapeamos los empleados formateando el nombre completo JUNTO con su puesto entre paréntesis
        const immediateBosses = employees.map(emp => {
            const fullName = `${emp.nombre || ""} ${emp.primerApellido || ""} ${emp.segundoApellido || ""}`.trim().toUpperCase();
            const positionName = emp.CatPuestos?.NombrePuesto ? ` (${emp.CatPuestos.NombrePuesto.toUpperCase()})` : "";

            return {
                value: String(emp.idEmpleado),
                label: `${fullName}${positionName}`
            };
        });

        return { publicationTypes, immediateBosses };
    }

    async createRequisition(activeUser: ActiveUserDto, companyId: number, requisitionDto: CreateRequisitionDto) {
        // Obtener configuración del módulo de reclutamiento para la empresa activa
        const config = await this.recruitmentConfigService.getConfiguracionReclutamiento(
            activeUser.idTenant,
            companyId,
        );
        const { validateSalaryLevel, validateHeadcount } = config.requisitions;

        // Obtener el puesto e incluir su nivel salarial asignado de una sola vez
        const position = await this.prisma.catPuestos.findUnique({
            where: {
                idPuesto: requisitionDto.idPuesto,
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
                Activo: true,
                aprobada: true,
                pendiente: false
            },
            include: { CatNivelesSalario: true }
        });

        if (!position) {
            throw new NotFoundException('El puesto seleccionado no existe, o no ha sido aprobado. Por favor, seleccione un puesto válido.');
        }

        // Validar consistencia lógica básica del rango ingresado en el DTO
        if (requisitionDto.salarioMinimo > requisitionDto.salarioMaximo) {
            throw new BadRequestException('El salario mínimo no puede ser mayor que el salario máximo.');
        }

        // Validar que el salario ingresado se encuentre dentro de los rangos del nivel salarial si está activada la regla
        if (validateSalaryLevel && position.CatNivelesSalario) {
            const { SalarioMinimo: nivelMin, SalarioMaximo: nivelMax, NombreNivel } = position.CatNivelesSalario;

            if (nivelMin !== null && requisitionDto.salarioMinimo < Number(nivelMin)) {
                throw new BadRequestException(
                    `El salario mínimo ingresado $${requisitionDto.salarioMinimo} es menor al permitido para el nivel salarial del puesto "${NombreNivel}" $${nivelMin}.`
                );
            }

            if (nivelMax !== null && requisitionDto.salarioMaximo > Number(nivelMax)) {
                throw new BadRequestException(
                    `El salario máximo ingresado $${requisitionDto.salarioMaximo} supera el límite permitido para el nivel salarial del puesto "${NombreNivel}" $${nivelMax}.`
                );
            }
        }

        // Validar disponibilidad de headcount si está activada la regla
        if (validateHeadcount) {
            const [allocation, occupiedPlazasCount] = await Promise.all([
                this.prisma.relPuestosUbicaciones.findUnique({
                    where: {
                        idPuesto_idSite: {
                            idPuesto: requisitionDto.idPuesto,
                            idSite: requisitionDto.idSite
                        }
                    },
                    select: {
                        PlazasAutorizadas: true
                    }
                }),
                this.prisma.empleados.count({
                    where: {
                        idTenant: activeUser.idTenant,
                        idEmpresa: companyId,
                        idPuesto: requisitionDto.idPuesto,
                        idSite: requisitionDto.idSite,
                        activo: true
                    }
                })
            ]);

            const authorizedPlazas = allocation?.PlazasAutorizadas ?? 0;
            const availablePlazas = authorizedPlazas - occupiedPlazasCount;

            if (requisitionDto.numeroVacantes > availablePlazas) {
                throw new BadRequestException(
                    `Cupo de plazas insuficiente. Plazas autorizadas en esta sede: ${authorizedPlazas}, ocupadas actualmente: ${occupiedPlazasCount}. Disponibles: ${availablePlazas}. Solicitaste: ${requisitionDto.numeroVacantes}.`
                );
            }
        }

        // Asegurar que idJefeInmediato sea un entero >= 1; en cualquier otro caso enviar null
        const rawJefeId: unknown = requisitionDto.idJefeInmediato;
        const parsedJefeId =
            typeof rawJefeId === 'number'
                ? rawJefeId
                : typeof rawJefeId === 'string' && rawJefeId.trim() !== ''
                    ? Number(rawJefeId)
                    : NaN;

        const normalizedJefeId: number | null =
            Number.isInteger(parsedJefeId) && parsedJefeId >= 1 ? parsedJefeId : null;

        const txResult = await this.prisma.$transaction(async (tx) => {
            const requisition = await tx.vacantes.create({
                data: {
                    idUsuarioCreador: activeUser.id,
                    idTenant: activeUser.idTenant,
                    idEmpresa: companyId,
                    idPuesto: requisitionDto.idPuesto,
                    idSite: requisitionDto.idSite,
                    idJefeInmediato: normalizedJefeId as number,
                    Motivo: requisitionDto.motivo,
                    numeroVacantes: requisitionDto.numeroVacantes,
                    SalarioMinimo: requisitionDto.salarioMinimo,
                    SalarioMaximo: requisitionDto.salarioMaximo,
                    InformacionExtra: requisitionDto.informacionExtra,
                    idEstatusVacante: 1,
                    idTipoPublicacion: requisitionDto.idTipoPublicacion,
                }
            });

            await tx.historicoMovimientos.create({
                data: {
                    idUsuario: activeUser.id,
                    idEmpresa: companyId,
                    accion: 'CREAR',
                    tablaOrigen: 'Vacantes',
                    idRegistro: String(requisition.idVacante),
                    descripcion: `Requisición creada por ${activeUser.first_name} ${activeUser.last_name}`,
                    fechaCreacion: new Date()
                }
            });

            let jefeSolicitante = null;
            const bossResult = await tx.$queryRaw<any[]>`
            SELECT u.uuid, u.email, u.first_name, u.last_name, u.phone
            FROM Empleados creador
            JOIN Empleados jefe ON creador.idJefeInmediato = jefe.idEmpleado
            JOIN auth_user u ON jefe.idUsuario = u.uuid
            WHERE creador.idUsuario = ${activeUser.uuid}
                AND creador.idEmpresa = ${companyId}
                AND jefe.activo = 1
                AND u.is_active = 1
        `;

            if (bossResult && bossResult.length > 0) {
                jefeSolicitante = bossResult[0];
            }

            return { requisition, jefeSolicitante };
        });

        if (txResult.jefeSolicitante) {
            const { uuid, email, phone, first_name, last_name } = txResult.jefeSolicitante;

            await this.notifications.notify({
                userUuid: uuid,
                notificationTypeCode: 'REQUISITION_CREATED',
                to: email,
                phone: phone,
                subject: "Nueva requisición de vacante creada",
                context: {
                    name: `${first_name} ${last_name}`,
                    requestingUser: `${activeUser.first_name} ${activeUser.last_name}`,
                    numberOfVacancies: txResult.requisition.numeroVacantes,
                    position: position.NombrePuesto,
                    date: txResult.requisition.fechaCreacion
                }
            });
        }

        return { message: 'Requisición validada y creada exitosamente.' };
    }

    async deleteRequisition(activeUser: ActiveUserDto, companyId: number, requisitionId: number) {
        await this.prisma.$transaction(async (tx) => {
            const requisition = await tx.vacantes.findUnique({
                where: { idVacante: requisitionId, idTenant: activeUser.idTenant, idEmpresa: companyId },
            });
            if (!requisition) throw new NotFoundException('No se encontró la requisición');

            await tx.historicoMovimientos.create({
                data: {
                    idUsuario: activeUser.id,
                    idEmpresa: companyId,
                    accion: 'ELIMINAR',
                    tablaOrigen: 'Vacantes',
                    idRegistro: String(requisitionId),
                    descripcion: `Requisición eliminada por ${activeUser.first_name} ${activeUser.last_name}`,
                    fechaCreacion: new Date()
                }
            });

            await tx.vacantes.delete({
                where: { idVacante: requisitionId },
            });
            return { message: 'Requisición eliminada exitosamente' };
        });
    }


    async evaluateRequisition(
        activeUser: ActiveUserDto,
        companyId: number,
        requisitionId: number,
        action: 'aprobar' | 'rechazar',
        recruiterId: number | undefined
    ) {
        const { requisition, permissions } = await this.findRequisitionById(
            activeUser,
            companyId,
            requisitionId
        );

        const currentStatus = requisition.idEstatusVacante;

        // Obtener los roles activos del usuario por nombre y tenant.
        const userRoles = await this.prisma.$queryRaw<Array<{ descripcion: string }>>`
        SELECT cr.descripcion
        FROM RelUsuarioRol rur
        INNER JOIN CatRoles cr
            ON cr.idRol = rur.idRol
        WHERE
            rur.idUsuario = ${activeUser.id}
            AND rur.activo = 1
            AND cr.activo = 1
            AND cr.idTenant = ${activeUser.idTenant}
    `;

        const normalizedRoles = userRoles.map(role =>
            String(role.descripcion || '')
                .trim()
                .toLowerCase()
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
        );

        const isHumanResources = normalizedRoles.includes('rh');
        const isRecruiter = normalizedRoles.includes('reclutador');
        const hasEmergencyApprovalRole = isHumanResources || isRecruiter;

        // RH o Reclutamiento tienen autorización especial para aprobar y publicar
        // sin importar el estatus en el que se encuentre la requisición.
        const canEvaluateAsEmergencyRole = hasEmergencyApprovalRole;

        if (!permissions.canApproveOrReject && !canEvaluateAsEmergencyRole) {
            throw new ForbiddenException(
                'No tienes privilegios para dictaminar esta requisición en su estatus actual.'
            );
        }

        // Determinar el contexto efectivo del usuario.
        // Si tiene RH o Reclutador, este rol tiene prioridad de emergencia;
        // si no, conserva el contexto original (JEFE_INMEDIATO, etc.).
        const userContextRole = isHumanResources
            ? 'RECURSOS_HUMANOS'
            : isRecruiter
                ? 'RECLUTADOR'
                : permissions.userContextRole;

        const isEmergencyPublisher =
            userContextRole === 'RECURSOS_HUMANOS' ||
            userContextRole === 'RECLUTADOR';

        const approverRoleLabel =
            userContextRole === 'RECURSOS_HUMANOS'
                ? 'Recursos Humanos'
                : userContextRole === 'RECLUTADOR'
                    ? 'Reclutamiento'
                    : 'el Jefe Inmediato';

        // Obtener información del creador original.
        const creadorUser = await this.prisma.auth_user.findUnique({
            where: {
                id: requisition.idUsuarioCreador
            },
            select: {
                uuid: true,
                email: true,
                phone: true,
                first_name: true,
                last_name: true
            }
        });

        // =========================================================
        // RECHAZAR REQUISICIÓN
        // =========================================================
        if (action === 'rechazar') {

            let rejectionStatus: number;

            if (userContextRole === 'JEFE_INMEDIATO' && currentStatus === 1) {
                rejectionStatus = 3;
            } else if (isEmergencyPublisher) {
                rejectionStatus = 6;
            } else {
                throw new ForbiddenException(
                    'No puedes rechazar esta requisición en su estatus actual.'
                );
            }

            await this.prisma.$transaction(async (tx) => {
                await tx.vacantes.update({
                    where: {
                        idVacante: requisitionId
                    },
                    data: {
                        idEstatusVacante: rejectionStatus
                    }
                });

                await tx.historicoMovimientos.create({
                    data: {
                        idUsuario: activeUser.id,
                        idEmpresa: companyId,
                        accion: 'RECHAZAR',
                        tablaOrigen: 'Vacantes',
                        idRegistro: String(requisitionId),
                        descripcion: `Requisición rechazada por ${approverRoleLabel}: ${activeUser.first_name} ${activeUser.last_name}`,
                        fechaCreacion: new Date()
                    }
                });
            });

            return {
                message: 'Requisición rechazada exitosamente.'
            };
        }

        // =========================================================
        // APROBACIÓN DEL MANAGER (FLUJO ORIGINAL INTACTO)
        // Estatus 1 -> Estatus 2
        // =========================================================
        if (
            currentStatus === 1 &&
            userContextRole === 'JEFE_INMEDIATO'
        ) {

            await this.prisma.$transaction(async (tx) => {
                await tx.vacantes.update({
                    where: {
                        idVacante: requisitionId
                    },
                    data: {
                        idEstatusVacante: 2
                    }
                });

                await tx.historicoMovimientos.create({
                    data: {
                        idUsuario: activeUser.id,
                        idEmpresa: companyId,
                        accion: 'APROBAR',
                        tablaOrigen: 'Vacantes',
                        idRegistro: String(requisitionId),
                        descripcion: `Requisición aprobada por el Manager: ${activeUser.first_name} ${activeUser.last_name}`,
                        fechaCreacion: new Date()
                    }
                });
            });

            // Consultar usuarios de RH por nombre de rol,
            // sin depender de un ID fijo.
            try {
                const rhUsers = await this.prisma.$queryRaw<
                    Array<{
                        uuid: string;
                        email: string;
                        phone: string;
                        first_name: string;
                        last_name: string;
                    }>
                >`
                SELECT DISTINCT
                    au.uuid,
                    au.email,
                    au.phone,
                    au.first_name,
                    au.last_name
                FROM auth_user au
                INNER JOIN RelUsuarioEmpresa rue
                    ON au.id = rue.idUsuario
                INNER JOIN RelUsuarioRol rur
                    ON au.id = rur.idUsuario
                INNER JOIN CatRoles cr
                    ON cr.idRol = rur.idRol
                WHERE
                    rue.idEmpresa = ${companyId}
                    AND rue.activo = 1
                    AND rur.activo = 1
                    AND cr.activo = 1
                    AND cr.idTenant = ${activeUser.idTenant}
                    AND LOWER(TRIM(cr.descripcion)) = 'rh'
                    AND au.idTenant = ${activeUser.idTenant}
                    AND au.is_active = 1
            `;

                const notificationPromises: Promise<any>[] = [];

                // Notificar al creador original.
                if (creadorUser) {
                    notificationPromises.push(
                        this.notifications.notify({
                            userUuid: creadorUser.uuid,
                            notificationTypeCode: 'REQUISITION_APPROVED_BY_MANAGER',
                            to: creadorUser.email,
                            phone: creadorUser.phone,
                            subject: 'Tu requisición fue autorizada por tu Manager',
                            context: {
                                requestId: requisition.idVacante,
                                action: 'aprobar',
                                requestDate: requisition.fechaCreacion?.toLocaleDateString() || ''
                            }
                        }).catch(err =>
                            console.error(
                                `Error notificando al creador original: ${err.message}`
                            )
                        )
                    );
                }

                // Notificar a los usuarios de RH.
                for (const rh of rhUsers) {
                    notificationPromises.push(
                        this.notifications.notify({
                            userUuid: rh.uuid,
                            notificationTypeCode: 'REQUISITION_APPROVED_BY_MANAGER_TO_RH',
                            to: rh.email,
                            phone: rh.phone,
                            subject: 'Nueva requisición pendiente de publicación',
                            context: {
                                name: `${rh.first_name} ${rh.last_name}`,
                                requestId: requisition.idVacante,
                                requestDate: requisition.fechaCreacion?.toLocaleDateString() || '',
                                shortDescription: 'Puesto pendiente de validación final por RH.'
                            }
                        }).catch(err =>
                            console.error(
                                `Error notificando a RH (${rh.uuid}): ${err.message}`
                            )
                        )
                    );
                }

                await Promise.all(notificationPromises);

            } catch (notifError) {
                console.error(
                    'Error procesando las alertas de aprobación:',
                    notifError
                );
            }

            return {
                message: 'Requisición aprobada por el Manager. Enviada a Recursos Humanos.'
            };
        }

        // =========================================================
        // APROBACIÓN Y PUBLICACIÓN DE EMERGENCIA (RH o RECLUTADOR)
        // Aplica sin importar el estatus actual.
        // =========================================================
        if (isEmergencyPublisher) {

            const baseUrl = this.configService
                .get<string>('FRONT_URL')
                ?.replace(/\/+$/, '');

            if (!baseUrl) {
                throw new Error(
                    'No se encuentra configurada la variable FRONT_URL.'
                );
            }

            const publicUiUrl = `${baseUrl}/job-board/${requisitionId}`;

            // Enlaces de origen para compartir la vacante.
            const links = {
                slugLinkedin: `${publicUiUrl}?utm_source=linkedin`,
                slugFacebook: `${publicUiUrl}?utm_source=facebook`,
                slugInstagram: `${publicUiUrl}?utm_source=instagram`,
                slugTikTok: `${publicUiUrl}?utm_source=tiktok`,
                slugOCC: `${publicUiUrl}?utm_source=occ`,
                slugComputrabajo: `${publicUiUrl}?utm_source=computrabajo`,
                slugIndeed: `${publicUiUrl}?utm_source=indeed`,
                slugGlassdoor: `${publicUiUrl}?utm_source=glassdoor`,
                slugTalent: `${publicUiUrl}?utm_source=talent`,
                slugGoogleJobs: `${publicUiUrl}?utm_source=google_jobs`,
                slugTwitter: `${publicUiUrl}?utm_source=x`,
                slugWhatsApp: `${publicUiUrl}?utm_source=whatsapp`,
                slugTelegram: `${publicUiUrl}?utm_source=telegram`,
            };

            const position = await this.prisma.$transaction(async (tx) => {

                const [updatedRequisition, catPuestoResult] = await Promise.all([

                    // Publicar definitivamente la requisición.
                    tx.vacantes.update({
                        where: {
                            idVacante: requisitionId
                        },
                        data: {
                            idEstatusVacante: 5,
                            links,
                            idReclutadorAsignado: recruiterId
                        }
                    }),

                    tx.catPuestos.findUnique({
                        where: {
                            idPuesto: requisition.idPuesto
                        }
                    })
                ]);

                await tx.historicoMovimientos.create({
                    data: {
                        idUsuario: activeUser.id,
                        idEmpresa: companyId,
                        accion: 'APROBAR',
                        tablaOrigen: 'Vacantes',
                        idRegistro: String(requisitionId),
                        descripcion: `Requisición aprobada y publicada por ${approverRoleLabel}: ${activeUser.first_name} ${activeUser.last_name}`,
                        fechaCreacion: new Date()
                    }
                });

                return catPuestoResult;
            });

            // Notificar al creador original.
            if (creadorUser) {
                this.notifications.notify({
                    userUuid: creadorUser.uuid,
                    notificationTypeCode: 'REQUISITION_APPROVED_BY_RH',
                    to: creadorUser.email,
                    phone: creadorUser.phone,
                    subject: `Tu requisición fue autorizada y publicada por ${approverRoleLabel}`,
                    context: {
                        positionName: position?.NombrePuesto,
                        requestDate: requisition.fechaCreacion?.toLocaleDateString() || ''
                    }
                }).catch(err =>
                    console.error(`Error notificando al creador original: ${err.message}`)
                );
            }

            return {
                message: currentStatus === 1
                    ? `Requisición aprobada y publicada directamente por ${approverRoleLabel}.`
                    : `Requisición aprobada y publicada con éxito por ${approverRoleLabel}.`,
                urls: links
            };
        }

        throw new ForbiddenException('No puedes aprobar esta requisición en su estatus actual.');
    }

}
