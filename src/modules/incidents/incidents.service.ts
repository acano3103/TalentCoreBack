import { BadRequestException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { QueryIncidentsDto } from './dto/query-incidents.dto';
import { Prisma } from 'generated/prisma/client';
import { ModuloOrigenEnum } from '../approvals/enums/approval-origin.enum';
import { obtenerIniciales } from '../approvals/utils/approvals.utils';
import { GetIncidentRequestDetailDto } from './dto/get-incident-request-detail.dto';
import { QueryIncidentsCalendarDto } from './dto/query-incidents-calendar.dto';

@Injectable()
export class IncidentsService {
    private readonly logger = new Logger(IncidentsService.name);

    constructor(
        private prisma: PrismaService,
    ) { }

    async findAll(
        activeUser: ActiveUserDto,
        companyId: number,
        query: QueryIncidentsDto,
    ) {
        const page = Math.max(1, query.page ?? 1);
        const limit = Math.min(100, Math.max(1, query.limit ?? 10));
        const search = query.search?.trim();
        const { status, siteId, positionId, areaId, tipoMovimientoId } = query;

        const andConditions: Prisma.SolicitudesIncidenciasWhereInput[] = [
            {
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
            },
        ];

        // Filtro opcional por estatus.
        if (status) {
            andConditions.push({ estatus: status });
        }

        // Filtro opcional por tipo de incidencia.
        if (tipoMovimientoId) {
            andConditions.push({ idTipoMovimiento: tipoMovimientoId });
        }

        // Filtros relacionados con el empleado: site, puesto y área (vía puesto).
        const empleadoWhere: Prisma.EmpleadosWhereInput = {};
        let tieneFiltroEmpleado = false;

        if (siteId) {
            empleadoWhere.idSite = siteId;
            tieneFiltroEmpleado = true;
        }

        if (positionId) {
            empleadoWhere.idPuesto = positionId;
            tieneFiltroEmpleado = true;
        }

        if (areaId) {
            empleadoWhere.CatPuestos = {
                idArea: areaId,
            };
            tieneFiltroEmpleado = true;
        }

        if (tieneFiltroEmpleado) {
            andConditions.push({
                Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                    is: empleadoWhere,
                },
            });
        }

        // Búsqueda por datos de la solicitud y del empleado.
        if (search) {
            andConditions.push({
                OR: [
                    { comentarios: { contains: search } },
                    { CatTipoMovimiento: { is: { nombre: { contains: search } } } },
                    { CatTipoMovimiento: { is: { codigo: { contains: search } } } },
                    {
                        Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                            is: { nombre: { contains: search } },
                        },
                    },
                    {
                        Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                            is: { primerApellido: { contains: search } },
                        },
                    },
                    {
                        Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                            is: { segundoApellido: { contains: search } },
                        },
                    },
                ],
            });
        }

        const where: Prisma.SolicitudesIncidenciasWhereInput = {
            AND: andConditions,
        };

        // Total de solicitudes que cumplen los filtros, sin paginar.
        const [total, solicitudes] = await this.prisma.$transaction([
            this.prisma.solicitudesIncidencias.count({
                where,
            }),

            this.prisma.solicitudesIncidencias.findMany({
                where,
                include: {
                    Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                        select: {
                            idEmpleado: true,
                            nombre: true,
                            primerApellido: true,
                            segundoApellido: true,
                            idJefeInmediato: true,
                            idSite: true,
                            idPuesto: true,
                            CatPuestos: {
                                select: {
                                    idPuesto: true,
                                    idArea: true,
                                },
                            },
                        },
                    },
                    CatTipoMovimiento: true,
                },
                orderBy: [
                    { fechaRegistro: 'desc' },
                    { idSolicitud: 'desc' },
                ],
                skip: (page - 1) * limit,
                take: limit,
            }),
        ]);

        const requests = solicitudes.map((inc) => {
            const empleado = inc.Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados;

            const nombreCompleto = [
                empleado?.nombre,
                empleado?.primerApellido,
                empleado?.segundoApellido,
            ]
                .filter(Boolean)
                .join(' ');

            return {
                idOrigen: inc.idSolicitud,
                origenModulo: ModuloOrigenEnum.INCIDENCIA,
                idEmpleado: empleado?.idEmpleado ?? inc.idEmpleado,
                empleadoNombreCompleto: nombreCompleto || 'Sin empleado',
                empleadoIniciales: obtenerIniciales(
                    empleado?.nombre ?? '',
                    empleado?.primerApellido ?? '',
                ),
                comentarioOMotivo: inc.comentarios ?? null,
                idTipoMovimiento: inc.idTipoMovimiento,
                tipoMovimientoNombre: inc.CatTipoMovimiento?.nombre ?? 'Incidencia',
                codigoTipoSolicitud: inc.CatTipoMovimiento?.codigo ?? 'INCIDENCIA',
                // Estado real de la solicitud.
                estatusCodigo: inc.estatus,
                estatusNombre: inc.estatus,
                fechaSolicitud: inc.fechaRegistro,
                // Datos originales útiles para el detalle administrativo.
                solicitud: inc,
            };
        });

        return {
            requests,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page * limit < total,
                hasPreviousPage: page > 1,
            },
        };
    }

    async findAllRequested(
        activeUser: ActiveUserDto,
        companyId: number,
        query: QueryIncidentsDto,
    ) {
        const page = Math.max(1, query.page ?? 1);
        const limit = Math.min(100, Math.max(1, query.limit ?? 10));
        const search = query.search?.trim();
        const { status } = query;

        // Obtener el empleado asociado al usuario autenticado.
        const empleadoActual = await this.prisma.empleados.findFirst({
            where: {
                idUsuario: activeUser.uuid,
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
                activo: true,
            },
            select: {
                idEmpleado: true,
            },
        });

        // Si el usuario aún no tiene empleado asociado, devolver
        // una respuesta vacía en lugar de lanzar una excepción.
        if (!empleadoActual) {
            return {
                requests: [],
                pagination: {
                    page,
                    limit,
                    total: 0,
                    totalPages: 0,
                    hasNextPage: false,
                    hasPreviousPage: false,
                },
            };
        }

        const idEmpleadoActual = empleadoActual.idEmpleado;

        const where: Prisma.SolicitudesIncidenciasWhereInput = {
            idTenant: activeUser.idTenant,
            idEmpresa: companyId,

            // El empleado puede ver:
            // 1. Incidencias solicitadas para él mismo.
            // 2. Incidencias que él solicitó para otra persona.
            OR: [
                { idEmpleado: idEmpleadoActual },
                { solicitadoPorIdEmpleado: idEmpleadoActual },
            ],
        };

        // Filtro opcional por estatus.
        if (status) {
            where.estatus = status;
        }

        // Búsqueda.
        if (search) {
            where.AND = [
                {
                    OR: [
                        {
                            comentarios: {
                                contains: search,
                            },
                        },
                        {
                            CatTipoMovimiento: {
                                is: {
                                    nombre: {
                                        contains: search,
                                    },
                                },
                            },
                        },
                        {
                            CatTipoMovimiento: {
                                is: {
                                    codigo: {
                                        contains: search,
                                    },
                                },
                            },
                        },
                        {
                            Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                                is: {
                                    nombre: {
                                        contains: search,
                                    },
                                },
                            },
                        },
                        {
                            Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                                is: {
                                    primerApellido: {
                                        contains: search,
                                    },
                                },
                            },
                        },
                        {
                            Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                                is: {
                                    segundoApellido: {
                                        contains: search,
                                    },
                                },
                            },
                        },
                    ],
                },
            ];
        }

        const [total, solicitudes] = await this.prisma.$transaction([
            this.prisma.solicitudesIncidencias.count({
                where,
            }),

            this.prisma.solicitudesIncidencias.findMany({
                where,

                include: {
                    Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                        select: {
                            idEmpleado: true,
                            nombre: true,
                            primerApellido: true,
                            segundoApellido: true,
                            idJefeInmediato: true,

                            CatPuestos: {
                                select: {
                                    idPuesto: true,
                                    idArea: true,
                                },
                            },
                        },
                    },

                    CatTipoMovimiento: true,
                },

                orderBy: [
                    {
                        fechaRegistro: "desc",
                    },
                    {
                        idSolicitud: "desc",
                    },
                ],

                skip: (page - 1) * limit,
                take: limit,
            }),
        ]);

        const requests = solicitudes.map((inc) => {
            const empleado =
                inc.Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados;

            const nombreCompleto = [
                empleado?.nombre,
                empleado?.primerApellido,
                empleado?.segundoApellido,
            ]
                .filter(Boolean)
                .join(" ");

            return {
                idOrigen: inc.idSolicitud,
                origenModulo: ModuloOrigenEnum.INCIDENCIA,
                idEmpleado: empleado?.idEmpleado ?? inc.idEmpleado,
                empleadoNombreCompleto: nombreCompleto || "Sin empleado",
                empleadoIniciales: obtenerIniciales(
                    empleado?.nombre ?? "",
                    empleado?.primerApellido ?? "",
                ),
                comentarioOMotivo: inc.comentarios ?? null,
                idTipoMovimiento: inc.idTipoMovimiento,
                tipoMovimientoNombre:
                    inc.CatTipoMovimiento?.nombre ?? "Incidencia",
                codigoTipoSolicitud:
                    inc.CatTipoMovimiento?.codigo ?? "INCIDENCIA",
                estatusCodigo: inc.estatus,
                estatusNombre: inc.estatus,
                fechaSolicitud: inc.fechaRegistro,
                solicitud: inc,
            };
        });

        return {
            requests,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page * limit < total,
                hasPreviousPage: page > 1,
            },
        };
    }


    async getIncidentRequestDetail(
        activeUser: ActiveUserDto,
        companyId: number,
        query: GetIncidentRequestDetailDto,
    ) {
        if (query.origenModulo !== 'INCIDENCIA') {
            throw new BadRequestException('El módulo de la solicitud no es válido.');
        }

        const incidencia =
            await this.prisma.solicitudesIncidencias.findFirst({
                where: {
                    idSolicitud: query.idOrigen,
                    idTenant: activeUser.idTenant,
                    idEmpresa: companyId,
                },
                include: {
                    Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                        select: {
                            idEmpleado: true,
                            nombre: true,
                            primerApellido: true,
                            segundoApellido: true,
                        },
                    },
                    CatTipoMovimiento: true,
                },
            });

        if (!incidencia) {
            throw new NotFoundException('La solicitud no existe.');
        }

        const empleado = incidencia.Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados;

        const nombreCompleto = [
            empleado?.nombre,
            empleado?.primerApellido,
            empleado?.segundoApellido,
        ].filter(Boolean).join(' ');

        const request = {
            idOrigen: incidencia.idSolicitud,
            origenModulo: ModuloOrigenEnum.INCIDENCIA,
            idEmpleado: empleado?.idEmpleado ?? incidencia.idEmpleado,
            empleadoNombreCompleto: nombreCompleto,
            empleadoIniciales: obtenerIniciales(empleado?.nombre ?? '', empleado?.primerApellido ?? ''),
            comentarioOMotivo: incidencia.comentarios ?? null,
            idTipoMovimiento: incidencia.idTipoMovimiento,
            tipoMovimientoNombre: incidencia.CatTipoMovimiento?.nombre ?? 'Incidencia',
            codigoTipoSolicitud: incidencia.CatTipoMovimiento?.codigo ?? 'INCIDENCIA',
            estatusCodigo: incidencia.estatus,
            fechaSolicitud: incidencia.fechaRegistro,
            pasoActual: incidencia.pasoActual ?? 1,
        };

        return this.obtenerDetalleIncidenciaAutorizada(
            activeUser,
            companyId,
            request,
            false,
        );
    }

    async getIncidentRequestedDetail(
        activeUser: ActiveUserDto,
        companyId: number,
        query: GetIncidentRequestDetailDto,
    ) {
        if (query.origenModulo !== 'INCIDENCIA') {
            throw new BadRequestException(
                'El módulo de la solicitud no es válido.',
            );
        }

        // Obtener el empleado asociado al usuario autenticado.
        const empleadoActual = await this.prisma.empleados.findFirst({
            where: {
                idUsuario: activeUser.uuid,
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
            },
            select: {
                idEmpleado: true,
            },
        });

        if (!empleadoActual) {
            throw new NotFoundException(
                'No se encontró un empleado asociado al usuario autenticado.',
            );
        }

        const idEmpleadoActual = empleadoActual.idEmpleado;

        const incidencia =
            await this.prisma.solicitudesIncidencias.findFirst({
                where: {
                    idSolicitud: query.idOrigen,

                    // Seguridad por tenant y empresa.
                    idTenant: activeUser.idTenant,
                    idEmpresa: companyId,

                    // El usuario solamente puede consultar:
                    // 1. Incidencias solicitadas para él mismo.
                    // 2. Incidencias que él solicitó para otra persona.
                    OR: [
                        {
                            idEmpleado: idEmpleadoActual,
                        },
                        {
                            solicitadoPorIdEmpleado: idEmpleadoActual,
                        },
                    ],
                },

                include: {
                    Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                        select: {
                            idEmpleado: true,
                            nombre: true,
                            primerApellido: true,
                            segundoApellido: true,
                        },
                    },

                    CatTipoMovimiento: true,
                },
            });

        // Importante:
        // Si existe la solicitud pero no pertenece al usuario actual,
        // tampoco la revelamos. Para él simplemente "no existe".
        if (!incidencia) {
            throw new NotFoundException(
                'La solicitud no existe.',
            );
        }

        const empleado = incidencia.Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados;

        const nombreCompleto = [
            empleado?.nombre,
            empleado?.primerApellido,
            empleado?.segundoApellido,
        ]
            .filter(Boolean)
            .join(' ');

        const request = {
            idOrigen: incidencia.idSolicitud,
            origenModulo: ModuloOrigenEnum.INCIDENCIA,
            idEmpleado: empleado?.idEmpleado ?? incidencia.idEmpleado,
            empleadoNombreCompleto: nombreCompleto || 'Sin empleado',
            empleadoIniciales: obtenerIniciales(empleado?.nombre ?? '', empleado?.primerApellido ?? ''),
            comentarioOMotivo: incidencia.comentarios ?? null,
            idTipoMovimiento: incidencia.idTipoMovimiento,
            tipoMovimientoNombre: incidencia.CatTipoMovimiento?.nombre ?? 'Incidencia',
            codigoTipoSolicitud: incidencia.CatTipoMovimiento?.codigo ?? 'INCIDENCIA',
            estatusCodigo: incidencia.estatus,
            fechaSolicitud: incidencia.fechaRegistro,
            pasoActual: incidencia.pasoActual ?? 1,
        };

        return this.obtenerDetalleIncidenciaAutorizada(
            activeUser,
            companyId,
            request,
            false,
        );
    }

    async getCalendar(
        activeUser: ActiveUserDto,
        companyId: number,
        query: QueryIncidentsCalendarDto,
    ) {
        const now = new Date();
        const year = query.year ?? now.getFullYear();
        const month = query.month ?? now.getMonth() + 1; // 1..12

        // Rango del mes: [monthStart, nextMonthStart)
        const monthStart = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
        const nextMonthStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));

        // Si se filtra por estado, obtenemos los idSite que hacen match normalizado
        let allowedSiteIdsByState: number[] | undefined;
        if (query.state?.trim()) {
            const sites = await this.prisma.catSites.findMany({
                where: {
                    idTenant: activeUser.idTenant,
                    AND: [
                        {
                            OR: [
                                { idEmpresa: companyId },
                                { idEmpresa: null },
                            ],
                        },
                    ],
                    Activo: true,
                },
                select: {
                    idSite: true,
                    Estado: true,
                },
            });

            allowedSiteIdsByState = sites
                .filter((s) => this.matchesMexicanState(s.Estado, query.state))
                .map((s) => s.idSite);

            // Si no hay ningún site que coincida con el estado, devolvemos vacío de inmediato
            if (allowedSiteIdsByState.length === 0) {
                return {
                    year,
                    month,
                    incidents: [],
                };
            }
        }

        // Combinamos filtro directo de siteId con los idSite filtrados por estado
        let effectiveSiteIds: number[] | undefined;
        if (query.siteId && allowedSiteIdsByState) {
            effectiveSiteIds = allowedSiteIdsByState.includes(query.siteId) ? [query.siteId] : [];
            if (effectiveSiteIds.length === 0) {
                return { year, month, incidents: [] };
            }
        } else if (query.siteId) {
            effectiveSiteIds = [query.siteId];
        } else if (allowedSiteIdsByState) {
            effectiveSiteIds = allowedSiteIdsByState;
        }

        // Filtro sobre el empleado relacionado
        const employeeWhere: Prisma.EmpleadosWhereInput = {
            idTenant: activeUser.idTenant,
            idEmpresa: companyId,
        };

        if (query.employeeId) {
            employeeWhere.idEmpleado = query.employeeId;
        }

        if (effectiveSiteIds) {
            employeeWhere.idSite = { in: effectiveSiteIds };
        }

        if (query.positionId || query.areaId) {
            employeeWhere.CatPuestos = {
                ...(query.positionId ? { idPuesto: query.positionId } : {}),
                ...(query.areaId ? { idArea: query.areaId } : {}),
            };
        }

        const where: Prisma.SolicitudesIncidenciasWhereInput = {
            idTenant: activeUser.idTenant,
            idEmpresa: companyId,
            estatus: 'APROBADA',
            // Solapamiento con el mes: inicia antes de que termine el mes y termina el día 1 del mes o después
            fechaInicio: { lt: nextMonthStart },
            fechaFin: { gte: monthStart },
            Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                is: employeeWhere,
            },
        };

        const solicitudes = await this.prisma.solicitudesIncidencias.findMany({
            where,
            include: {
                Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados: {
                    select: {
                        idEmpleado: true,
                        numeroEmpleado: true,
                        nombre: true,
                        primerApellido: true,
                        segundoApellido: true,
                        idSite: true,
                        idPuesto: true,
                        CatPuestos: {
                            select: {
                                idPuesto: true,
                                NombrePuesto: true,
                                idArea: true,
                            },
                        },
                    },
                },
                CatTipoMovimiento: true,
                SolicitudesVacacionesDetalle: true,
                SolicitudesPermisosDetalle: true,
                SolicitudesIncapacidadesDetalle: true,
            },
            orderBy: [
                { fechaInicio: 'asc' },
                { idSolicitud: 'asc' },
            ],
        });

        // Calculamos la fecha efectiva de fin: en vacaciones, fechaFin es el día de regreso,
        // por lo que el último día real de ausencia es el día anterior a fechaFin.
        const solicitudesConRangoEfectivo = solicitudes
            .map((inc) => {
                const isVacation = this.isVacationIncident(inc);
                const effectiveEndDate = isVacation
                    ? this.getLastVacationDay(inc.fechaInicio, inc.fechaFin)
                    : inc.fechaFin;

                return {
                    ...inc,
                    effectiveEndDate,
                };
            })
            // Descartar vacaciones cuyo día de regreso fue el 1ro de este mes (su último día real fue el mes anterior)
            .filter((inc) => {
                const endDayStart = new Date(
                    Date.UTC(
                        inc.effectiveEndDate.getUTCFullYear(),
                        inc.effectiveEndDate.getUTCMonth(),
                        inc.effectiveEndDate.getUTCDate(),
                        0, 0, 0, 0,
                    ),
                );
                return endDayStart >= monthStart;
            });

        // Enriquecemos con nombre de área y estado del site
        const areaIds = Array.from(
            new Set(
                solicitudesConRangoEfectivo
                    .map((s) => s.Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados?.CatPuestos?.idArea)
                    .filter((id): id is number => typeof id === 'number'),
            ),
        );
        const siteIds = Array.from(
            new Set(
                solicitudesConRangoEfectivo
                    .map((s) => s.Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados?.idSite)
                    .filter((id): id is number => typeof id === 'number'),
            ),
        );

        const areasList = areaIds.length
            ? await this.prisma.catAreas.findMany({
                where: { idArea: { in: areaIds } },
                select: { idArea: true, Descripcion: true },
            })
            : [];

        const sitesList = siteIds.length
            ? await this.prisma.catSites.findMany({
                where: { idSite: { in: siteIds } },
                select: { idSite: true, Descripcion: true, Estado: true },
            })
            : [];

        const areaMap = new Map<number, string>(
            areasList.map((a) => [a.idArea, a.Descripcion]),
        );

        type SiteSummary = {
            idSite: number;
            Descripcion: string | null;
            Estado: string | null;
        };

        const siteMap = new Map<number, SiteSummary>(
            sitesList.map((s) => [s.idSite, s]),
        );

        const incidents = solicitudesConRangoEfectivo.map((inc) => {
            const emp = inc.Empleados_SolicitudesIncidencias_idEmpleadoToEmpleados;
            const site = emp?.idSite ? siteMap.get(emp.idSite) : undefined;
            const areaId = emp?.CatPuestos?.idArea ?? null;

            const nombreCompleto = [emp?.nombre, emp?.primerApellido, emp?.segundoApellido]
                .filter(Boolean)
                .join(' ');

            return {
                idSolicitud: inc.idSolicitud,
                idEmpleado: inc.idEmpleado,
                numeroEmpleado: emp?.numeroEmpleado ?? null,
                empleadoNombreCompleto: nombreCompleto || 'Sin empleado',
                idSite: emp?.idSite ?? null,
                siteNombre: site?.Descripcion ?? null,
                estadoUbicacion: site?.Estado ?? null,
                idPuesto: emp?.idPuesto ?? null,
                puestoNombre: emp?.CatPuestos?.NombrePuesto ?? null,
                idArea: areaId,
                areaNombre: areaId ? areaMap.get(areaId) ?? null : null,
                idTipoMovimiento: inc.idTipoMovimiento,
                tipoCodigo: inc.CatTipoMovimiento?.codigo ?? null,
                tipoNombre: inc.CatTipoMovimiento?.nombre ?? 'Incidencia',
                fechaInicio: inc.fechaInicio,
                fechaFin: inc.effectiveEndDate,
                totalDiasLaborales: Number(inc.totalDiasLaborales),
                estatus: inc.estatus,
                comentarios: inc.comentarios ?? null,
            };
        });

        return {
            year,
            month,
            incidents,
        };
    }

    private isVacationIncident(inc: {
        SolicitudesVacacionesDetalle?: unknown | null;
        CatTipoMovimiento?: { codigo?: string | null; nombre?: string | null } | null;
    }): boolean {
        if (Array.isArray(inc.SolicitudesVacacionesDetalle)) {
            if (inc.SolicitudesVacacionesDetalle.length > 0) return true;
        } else if (inc.SolicitudesVacacionesDetalle) {
            return true;
        }

        const normalizedType = this.normalizeText(
            `${inc.CatTipoMovimiento?.codigo ?? ''} ${inc.CatTipoMovimiento?.nombre ?? ''}`,
        );
        return normalizedType.includes('vac');
    }

    private getLastVacationDay(fechaInicio: Date, fechaFin: Date): Date {
        const startDayUtc = Date.UTC(
            fechaInicio.getUTCFullYear(),
            fechaInicio.getUTCMonth(),
            fechaInicio.getUTCDate(),
        );
        const endDayUtc = Date.UTC(
            fechaFin.getUTCFullYear(),
            fechaFin.getUTCMonth(),
            fechaFin.getUTCDate(),
        );

        const oneDayMs = 24 * 60 * 60 * 1000;
        const previousDayUtc = endDayUtc - oneDayMs;

        // Nunca devolver una fecha anterior a fechaInicio
        const safeLastDayUtc = Math.max(startDayUtc, previousDayUtc);
        return new Date(safeLastDayUtc);
    }

    // ------------------------------------------------------------------
    // Helpers 
    // ------------------------------------------------------------------

    async obtenerDetalleIncidenciaAutorizada(
        activeUser: ActiveUserDto,
        companyId: number,
        request: any,
        soloPendientes: boolean = false,
    ) {
        const codigo = String(request.codigoTipoSolicitud ?? '').trim().toUpperCase();

        // Resolver el tipo de incidencia.
        const esVacaciones = codigo === 'VACACIONES' || request.idTipoMovimiento === 6;
        const esPermiso = ['PERMISO_SIN_GOCE', 'PERMISO_CON_GOCE'].includes(codigo);
        const esIncapacidad = codigo === 'INCAPACIDAD_MEDICA';

        if (!esVacaciones && !esPermiso && !esIncapacidad) {
            throw new BadRequestException('El detalle de este tipo de incidencia todavía no está implementado.');
        }

        // 1. Consultar la solicitud principal.
        const solicitud = await this.prisma.solicitudesIncidencias.findFirst({
            where: {
                idSolicitud: request.idOrigen,
                idTenant: activeUser.idTenant,
                idEmpresa: companyId,
                idTipoMovimiento: request.idTipoMovimiento,
            },
            select: {
                idSolicitud: true,
                idTenant: true,
                idEmpresa: true,
                idEmpleado: true,
                solicitadoPorIdEmpleado: true,
                idTipoMovimiento: true,
                fechaInicio: true,
                fechaFin: true,
                totalDiasLaborales: true,
                estatus: true,
                pasoActual: true,
                idAprobador: true,
                fechaRespuesta: true,
                motivoRechazo: true,
                comentarios: true,
                esForzada: true,
                fechaRegistro: true,
            },
        });

        if (!solicitud) {
            throw new NotFoundException(
                'La solicitud no existe o no tienes permiso para consultarla.',
            );
        }

        // En el contexto de aprobaciones, solo permitir pendientes.
        if (soloPendientes && solicitud.estatus !== 'PENDIENTE') {
            throw new BadRequestException(
                'Esta solicitud ya no se encuentra pendiente de aprobación.',
            );
        }

        // 1.1 Consultar el site actual del empleado (Empleados.idSite -> CatSites.idSite).
        const idEmpleadoConsulta = request.idEmpleado ?? solicitud.idEmpleado;

        const empleadoConSite = idEmpleadoConsulta
            ? await this.prisma.empleados.findFirst({
                where: {
                    idEmpleado: idEmpleadoConsulta,
                    idTenant: activeUser.idTenant,
                },
                select: {
                    idSite: true,
                },
            })
            : null;

        const siteRecord = empleadoConSite?.idSite
            ? await this.prisma.catSites.findFirst({
                where: {
                    idSite: empleadoConSite.idSite,
                },
            })
            : null;

        const siteActual = this.formatearSite(siteRecord);

        // 2. Consultar el detalle específico.
        const tipoDetalle = esVacaciones
            ? 'VACACIONES'
            : esPermiso
                ? 'PERMISOS'
                : 'INCAPACIDADES';

        const detalle = await this.obtenerDetalleComplementarioIncidencia(
            solicitud.idSolicitud,
            tipoDetalle,
            activeUser.idTenant,
            companyId,
        );

        // 3. Construir el flujo o historial de aprobación.
        const flujo = await this.construirFlujoIncidencia(
            activeUser,
            companyId,
            solicitud,
            request,
        );

        // 4. Respuesta normalizada para el frontend.
        return {
            solicitud: {
                ...solicitud,
                tipo: tipoDetalle,
                tipoMovimientoNombre: request.tipoMovimientoNombre,
                codigoTipoSolicitud: request.codigoTipoSolicitud,
                empleadoNombreCompleto: request.empleadoNombreCompleto,
                empleadoIniciales: request.empleadoIniciales,
                idSite: empleadoConSite?.idSite ?? null,
                siteActual,
                ...detalle,
            },
            flujo,
        };
    }

    private async obtenerDetalleComplementarioIncidencia(
        idSolicitud: number,
        tipo: 'VACACIONES' | 'PERMISOS' | 'INCAPACIDADES',
        idTenant: number,
        idEmpresa: number,
    ) {
        switch (tipo) {
            case 'VACACIONES': {
                const vacaciones =
                    await this.prisma.solicitudesVacacionesDetalle.findUnique({
                        where: {
                            idSolicitud,
                        },
                        select: {
                            idVacacionDetalle: true,
                            idSolicitud: true,
                            periodoAnio: true,
                            diasPrimaVacacional: true,
                        },
                    });

                if (!vacaciones) {
                    throw new NotFoundException(
                        'No se encontró el detalle complementario de vacaciones.',
                    );
                }

                return {
                    vacaciones,
                };
            }

            case 'PERMISOS': {
                const permiso =
                    await this.prisma.solicitudesPermisosDetalle.findUnique({
                        where: {
                            idSolicitud,
                        },
                        select: {
                            idPermisoDetalle: true,
                            idSolicitud: true,
                            tipoPermiso: true,
                            tipoGoce: true,
                            tipoDuracion: true,
                            horaInicio: true,
                            horaFin: true,
                            regresaATrabajar: true,
                            duracion: true,
                            motivo: true,
                            observaciones: true,
                            solicitadoPorLider: true,
                            archivoNombreOriginal: true,
                            archivoRuta: true,
                            fechaRegistro: true,
                        },
                    });

                if (!permiso) {
                    throw new NotFoundException(
                        'No se encontró el detalle complementario del permiso.',
                    );
                }

                const archivo =
                    await this.prisma.archivosSolicitudes.findFirst({
                        where: {
                            idTenant,
                            idEmpresa,
                            moduloSolicitud: 'INCIDENCIAS',
                            idSolicitud,
                        },
                        orderBy: {
                            fechaRegistro: 'desc',
                        },
                        select: {
                            nombreOriginal: true,
                            rutaRelativa: true,
                        },
                    });

                return {
                    permiso: {
                        ...permiso,
                        archivoNombreOriginal:
                            archivo?.nombreOriginal ??
                            permiso.archivoNombreOriginal ??
                            null,
                        archivoRuta:
                            archivo?.rutaRelativa ??
                            permiso.archivoRuta ??
                            null,
                    },
                };
            }

            case 'INCAPACIDADES': {
                const incapacidad =
                    await this.prisma.solicitudesIncapacidadesDetalle.findUnique({
                        where: {
                            idSolicitud,
                        },
                        select: {
                            idIncapacidadDetalle: true,
                            idSolicitud: true,
                            tipoIncapacidad: true,
                            numeroCertificado: true,
                            institucionMedica: true,
                            observaciones: true,
                            solicitadoPorLider: true,
                            fechaRegistro: true,
                        },
                    });

                if (!incapacidad) {
                    throw new NotFoundException(
                        'No se encontró el detalle complementario de la incapacidad médica.',
                    );
                }

                const archivo =
                    await this.prisma.archivosSolicitudes.findFirst({
                        where: {
                            idTenant,
                            idEmpresa,
                            moduloSolicitud: 'INCIDENCIAS',
                            idSolicitud,
                        },
                        orderBy: {
                            fechaRegistro: 'desc',
                        },
                        select: {
                            idArchivoSolicitud: true,
                            nombreOriginal: true,
                            nombreAlmacenado: true,
                            rutaRelativa: true,
                            mimeType: true,
                            tamanoBytes: true,
                            fechaRegistro: true,
                        },
                    });

                return {
                    incapacidad: {
                        ...incapacidad,
                        archivoNombreOriginal:
                            archivo?.nombreOriginal ?? null,
                        archivoRuta:
                            archivo?.rutaRelativa ?? null,
                        archivo: archivo
                            ? {
                                idArchivoSolicitud:
                                    archivo.idArchivoSolicitud,
                                nombreOriginal:
                                    archivo.nombreOriginal,
                                nombreAlmacenado:
                                    archivo.nombreAlmacenado,
                                rutaRelativa:
                                    archivo.rutaRelativa,
                                mimeType:
                                    archivo.mimeType,
                                tamanoBytes:
                                    archivo.tamanoBytes?.toString() ?? null,
                                fechaRegistro:
                                    archivo.fechaRegistro,
                            }
                            : null,
                    },
                };
            }

            default:
                throw new BadRequestException(
                    'El tipo de incidencia no está soportado.',
                );
        }
    }

    private async construirFlujoIncidencia(
        activeUser: ActiveUserDto,
        companyId: number,
        solicitud: {
            idSolicitud: number;
            idTenant: number;
            idEmpresa: number;
            idTipoMovimiento: number;
            estatus: string;
            pasoActual: number | null;
            comentarios: string | null;
            fechaRespuesta: Date | null;
        },
        request: any,
    ) {
        // 1. Consultar los pasos de aprobación configurados.
        const flujoConfigurado =
            await this.prisma.configuracionFlujoPaso.findMany({
                where: {
                    idTenant: activeUser.idTenant,
                    idEmpresa: companyId,
                    idTipoMovimiento: solicitud.idTipoMovimiento,
                    activo: true,
                },
                orderBy: {
                    paso: 'asc',
                },
                select: {
                    idConfiguracionPaso: true,
                    paso: true,
                    codigoTipoSolicitud: true,
                    idModuloFlujo: true,
                    tipoAprobador: true,
                    nivelJerarquia: true,
                    autoAprobarSiSolicitante: true,
                    idRolAprobador: true,
                    modoAsignacionRol: true,
                    idUsuarioFijoRol: true,
                },
            });

        // 2. Consultar los pasos ejecutados, incluyendo aprobaciones
        // automáticas que hayan quedado registradas.
        const pasosEjecutados =
            await this.prisma.pasosAprobacionIncidencia.findMany({
                where: {
                    idSolicitud: solicitud.idSolicitud,
                },
                orderBy: {
                    paso: 'asc',
                },
                select: {
                    idPasoAprobacion: true,
                    idSolicitud: true,
                    paso: true,
                    tipoAprobador: true,
                    idRolAprobador: true,
                    estatus: true,
                    idUsuarioAprobador: true,
                    idEmpleadoAprobador: true,
                    comentarios: true,
                    fechaRespuesta: true,
                },
            });

        // 3. Buscar los usuarios que respondieron.
        const usuariosIds = [
            ...new Set(
                pasosEjecutados
                    .map((paso) => paso.idUsuarioAprobador)
                    .filter((id): id is string => Boolean(id)),
            ),
        ];

        const usuarios = usuariosIds.length
            ? await this.prisma.auth_user.findMany({
                where: {
                    idTenant: activeUser.idTenant,
                    uuid: {
                        in: usuariosIds,
                    },
                },
                select: {
                    uuid: true,
                    first_name: true,
                    last_name: true,
                    username: true,
                },
            })
            : [];

        const usuariosMap = new Map(
            usuarios.map((usuario) => [
                usuario.uuid,
                `${usuario.first_name ?? ''} ${usuario.last_name ?? ''}`.trim() ||
                usuario.username,
            ]),
        );

        // 4. Resolver los roles utilizados tanto en la configuración
        // como en los pasos que efectivamente se ejecutaron.
        const rolesIds = [
            ...new Set(
                [
                    ...flujoConfigurado.map((paso) => paso.idRolAprobador),
                    ...pasosEjecutados.map((paso) => paso.idRolAprobador),
                ].filter((id): id is number => id !== null),
            ),
        ];

        const roles = rolesIds.length
            ? await this.prisma.catRoles.findMany({
                where: {
                    idTenant: activeUser.idTenant,
                    idRol: {
                        in: rolesIds,
                    },
                },
                select: {
                    idRol: true,
                    descripcion: true,
                },
            })
            : [];

        const rolesMap = new Map(
            roles.map((rol) => [rol.idRol, rol.descripcion]),
        );

        // 5. Asociar los pasos ejecutados con los pasos configurados.
        const pasosMap = new Map(
            pasosEjecutados.map((paso) => [paso.paso, paso]),
        );

        let pasos;

        if (flujoConfigurado.length > 0) {
            // Existe flujo: mostrar los pasos configurados y su estado.
            pasos = flujoConfigurado.map((config) => {
                const ejecutado = pasosMap.get(config.paso);

                return {
                    paso: config.paso,
                    estatus: ejecutado?.estatus ?? 'PENDIENTE',
                    tipoAprobador: config.tipoAprobador,
                    nivelJerarquia: config.nivelJerarquia,
                    idRolAprobador: config.idRolAprobador,
                    nombreRolAprobador: config.idRolAprobador
                        ? rolesMap.get(config.idRolAprobador) ?? null
                        : null,
                    modoAsignacionRol: config.modoAsignacionRol,
                    idUsuarioFijoRol: config.idUsuarioFijoRol,

                    idPasoAprobacion: ejecutado?.idPasoAprobacion ?? null,
                    idUsuarioAprobador: ejecutado?.idUsuarioAprobador ?? null,
                    idEmpleadoAprobador: ejecutado?.idEmpleadoAprobador ?? null,

                    nombreUsuarioAprobador: ejecutado?.idUsuarioAprobador
                        ? usuariosMap.get(ejecutado.idUsuarioAprobador) ?? null
                        : null,

                    comentarios: ejecutado?.comentarios ?? null,
                    fechaRespuesta: ejecutado?.fechaRespuesta ?? null,
                };
            });
        } else if (pasosEjecutados.length > 0) {
            // No hay flujo configurado: mostrar el historial real.
            pasos = pasosEjecutados.map((ejecutado) => ({
                paso: ejecutado.paso,
                estatus: ejecutado.estatus,
                tipoAprobador: ejecutado.tipoAprobador,
                nivelJerarquia: null,
                idRolAprobador: ejecutado.idRolAprobador,
                nombreRolAprobador: ejecutado.idRolAprobador
                    ? rolesMap.get(ejecutado.idRolAprobador) ?? null
                    : null,
                modoAsignacionRol: null,
                idUsuarioFijoRol: null,

                idPasoAprobacion: ejecutado.idPasoAprobacion,
                idUsuarioAprobador: ejecutado.idUsuarioAprobador,
                idEmpleadoAprobador: ejecutado.idEmpleadoAprobador,

                nombreUsuarioAprobador: ejecutado.idUsuarioAprobador
                    ? usuariosMap.get(ejecutado.idUsuarioAprobador) ?? null
                    : null,

                comentarios: ejecutado.comentarios ??
                    'Solicitud aprobada automáticamente por falta de flujo de aprobación.',
                fechaRespuesta: ejecutado.fechaRespuesta,
            }));
        } else {
            // Respaldo por si no existe configuración ni historial.
            // No se guarda nada en la base de datos desde este método.
            pasos = [
                {
                    paso: solicitud.pasoActual ?? request.pasoActual ?? 1,
                    estatus: solicitud.estatus,
                    tipoAprobador: 'AUTOMATICO',
                    nivelJerarquia: null,
                    idRolAprobador: null,
                    nombreRolAprobador: null,
                    modoAsignacionRol: null,
                    idUsuarioFijoRol: null,

                    idPasoAprobacion: null,
                    idUsuarioAprobador: null,
                    idEmpleadoAprobador: null,
                    nombreUsuarioAprobador: null,

                    comentarios:
                        solicitud.comentarios ??
                        'Solicitud aprobada automáticamente por falta de flujo de aprobación.',
                    fechaRespuesta: solicitud.fechaRespuesta,
                },
            ];
        }

        const pasoActual = pasos.find(
            (paso) =>
                paso.estatus === 'PENDIENTE' &&
                paso.paso === (solicitud.pasoActual ?? request.pasoActual),
        );

        return {
            pasoActual:
                pasoActual?.paso ??
                solicitud.pasoActual ??
                request.pasoActual ??
                null,

            totalPasos: pasos.length,
            pasos,
            tieneFlujoConfigurado: flujoConfigurado.length > 0,
            aprobacionAutomatica: flujoConfigurado.length === 0,
        };
    }

    private formatearSite(site: any | null | undefined) {
        if (!site) return null;

        const lineaCalle = [
            site.Calle,
            site.NoExterior ? `#${site.NoExterior}` : null,
            site.NoInterior ? `Int. ${site.NoInterior}` : null,
        ]
            .filter(Boolean)
            .join(' ');

        const lineaUbicacion = [
            site.Colonia ? `Col. ${site.Colonia}` : null,
            site.MunicipioDelegacion,
            site.Estado,
            site.CodigoPostal ? `C.P. ${site.CodigoPostal}` : null,
            site.Pais,
        ]
            .filter(Boolean)
            .join(', ');

        const direccionCompleta =
            [lineaCalle, lineaUbicacion].filter(Boolean).join(', ') || null;

        return {
            idSite: site.idSite,
            nombre: site.Descripcion ?? null,
            descripcion: site.Descripcion ?? null,
            esPrincipal: Boolean(site.EsPrincipal),
            calle: site.Calle ?? null,
            noExterior: site.NoExterior ?? null,
            noInterior: site.NoInterior ?? null,
            colonia: site.Colonia ?? null,
            municipioDelegacion: site.MunicipioDelegacion ?? null,
            estado: site.Estado ?? null,
            codigoPostal: site.CodigoPostal ?? null,
            pais: site.Pais ?? null,
            latitud: site.Latitud != null ? Number(site.Latitud) : null,
            longitud: site.Longitud != null ? Number(site.Longitud) : null,
            zonaFronteriza: Boolean(site.ZonaFronteriza),
            tipoAsistencia: site.TipoAsistencia ?? null,
            zonaHoraria: site.zonaHoraria ?? null,
            direccionCompleta,
        };
    }

    private normalizeText(value?: string | null): string {
        if (!value) return '';
        return value
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    private matchesMexicanState(siteState?: string | null, filterState?: string): boolean {
        const normalizedFilter = this.normalizeText(filterState);
        if (!normalizedFilter) return true;

        const normalizedSiteState = this.normalizeText(siteState);
        if (!normalizedSiteState) return false;

        // Coincidencia directa o parcial (ej. "veracruz" vs "veracruz de ignacio de la llave")
        if (
            normalizedSiteState.includes(normalizedFilter) ||
            normalizedFilter.includes(normalizedSiteState)
        ) {
            return true;
        }

        // Variantes comunes en México
        const aliases: Record<string, string[]> = {
            'ciudad de mexico': ['cdmx', 'distrito federal', 'df', 'mexico cdmx'],
            'estado de mexico': ['edomex', 'mex'],
            'michoacan': ['michoacan de ocampo'],
            'veracruz': ['veracruz de ignacio de la llave'],
            'coahuila': ['coahuila de zaragoza'],
            'queretaro': ['queretaro arteaga', 'santiago de queretaro'],
            'yucatan': ['yucatan'],
        };

        for (const [canonical, variants] of Object.entries(aliases)) {
            const group = [canonical, ...variants];
            const filterInGroup = group.some(
                (v) => normalizedFilter === v || normalizedFilter.includes(v) || v.includes(normalizedFilter),
            );
            const siteInGroup = group.some(
                (v) => normalizedSiteState === v || normalizedSiteState.includes(v) || v.includes(normalizedSiteState),
            );
            if (filterInGroup && siteInGroup) {
                return true;
            }
        }

        return false;
    }
}
