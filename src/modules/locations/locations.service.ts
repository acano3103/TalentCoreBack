import {
    BadRequestException,
    Injectable,
    InternalServerErrorException,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { CreateLocationDto } from './dto/create-location.dto';
import { UpdateLocationDto } from './dto/update-location.dto';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import * as ExcelJS from 'exceljs';
import { CatSites_TipoAsistencia, Prisma } from 'generated/prisma/client';
import { ExcelColumn, ExcelExportService } from 'src/common/services/excel-export.service';
import { getCanalLabel } from 'src/constants/attendance.constants';
import { GoogleGeocodingResponse } from './interfaces/locations.interface';
import { GoogleMapsService } from 'src/common/services/google-maps/google-maps.service';


@Injectable()
export class LocationsService {
    private readonly logger = new Logger(LocationsService.name);

    constructor(
        private prismaService: PrismaService,
        private excelExportService: ExcelExportService,
        private readonly googleMapsService: GoogleMapsService,
    ) { }

    /**
      * Where común de ubicaciones (empresa, tenant, unidad operativa, registro patronal, estatus y búsqueda).
      * Lo usan la tabla paginada y la exportación, para que ambas filtren igual.
      */
    private buildLocationsWhere(
        companyId: number,
        user: ActiveUserDto,
        query?: string,
        operatingUnitId?: number | string | null,
        patronalRecordId?: number | string | null,
        status?: string | null,
    ): Prisma.CatSitesWhereInput {
        const normalizedStatus = status?.trim().toUpperCase();
        let activoFilter: boolean | undefined;

        if (normalizedStatus === 'ACTIVOS' || normalizedStatus === 'ACTIVE' || normalizedStatus === '1' || normalizedStatus === 'TRUE') {
            activoFilter = true;
        } else if (normalizedStatus === 'INACTIVOS' || normalizedStatus === 'INACTIVE' || normalizedStatus === '0' || normalizedStatus === 'FALSE') {
            activoFilter = false;
        }

        const parsedUnitId = operatingUnitId !== null && operatingUnitId !== undefined && operatingUnitId !== ''
            ? Number(operatingUnitId)
            : NaN;

        const parsedPatronalId = patronalRecordId !== null && patronalRecordId !== undefined && patronalRecordId !== ''
            ? Number(patronalRecordId)
            : NaN;

        const where: Prisma.CatSitesWhereInput = {
            idEmpresa: Number(companyId),
            idTenant: user.idTenant as number,
            ...(Number.isFinite(parsedUnitId) && parsedUnitId > 0 ? { idUnidadOperativa: parsedUnitId } : {}),
            ...(Number.isFinite(parsedPatronalId) && parsedPatronalId > 0 ? { idRegistroPatronal: parsedPatronalId } : {}),
            ...(activoFilter !== undefined ? { Activo: activoFilter } : {}),
        };

        if (query && query.trim()) {
            const q = query.trim();
            where.OR = [
                { Descripcion: { contains: q } },
                { Estado: { contains: q } },
                { MunicipioDelegacion: { contains: q } },
                { Colonia: { contains: q } },
                { Calle: { contains: q } },
                { CodigoPostal: { contains: q } },
            ];
        }

        return where;
    }

    // Obtiene todas las ubicaciones de una empresa
    async findAll(
        companyId: number,
        page: number,
        query: string,
        limit: number,
        user: ActiveUserDto,
        operatingUnitId?: number | null,
        patronalRecordId?: number | null,
        status?: string | null,
    ) {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }

        const pageNumber = Math.max(1, Number(page) || 1);
        const limitNumber = Math.max(1, Number(limit) || 10);
        const skip = (pageNumber - 1) * limitNumber;

        const whereCondition = this.buildLocationsWhere(
            companyId,
            user,
            query,
            operatingUnitId,
            patronalRecordId,
            status,
        );

        const [sites, total] = await Promise.all([
            this.prismaService.catSites.findMany({
                where: whereCondition,
                skip: skip,
                take: limitNumber,
                orderBy: { idSite: 'desc' },
            }),
            this.prismaService.catSites.count({ where: whereCondition }),
        ]);

        const hasFilters = Boolean(query || operatingUnitId || patronalRecordId || status);

        if ((!sites || sites.length === 0) && pageNumber === 1 && !hasFilters) {
            return {
                locations: [],
                total: 0,
                currentPage: pageNumber,
                totalPages: 1,
            };
        }

        const siteIds = sites.map((site) => site.idSite);

        const activeCounts = siteIds.length
            ? await this.prismaService.empleados.groupBy({
                by: ['idSite'],
                where: {
                    idSite: { in: siteIds },
                    idTenant: user.idTenant,
                    idEmpresa: companyId,
                    activo: true,
                },
                _count: {
                    _all: true,
                },
            })
            : [];

        const countBySite = new Map<number, number>(
            activeCounts
                .filter((row) => row.idSite !== null)
                .map((row) => [row.idSite as number, row._count._all]),
        );

        const locations = sites.map((site) => ({
            ...site,
            activeEmployeesCount: countBySite.get(site.idSite) ?? 0,
        }));

        return {
            locations,
            total,
            currentPage: pageNumber,
            totalPages: Math.ceil(total / limitNumber) || 1,
        };
    }

    // Exporta a Excel TODAS las ubicaciones que cumplan los filtros (sin paginar)
    async exportLocations(
        companyId: number,
        user: ActiveUserDto,
        filters: { search?: string; operatingUnitId?: string; activo?: string; fechaDesde?: string; fechaHasta?: string },
    ): Promise<Buffer> {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }

        const where = this.buildLocationsWhere(companyId, user, filters.search?.trim(), filters.operatingUnitId);

        // Estatus: 'true' = activas, 'false' = inactivas, vacío = todas
        if (filters.activo === 'true') where.Activo = true;
        if (filters.activo === 'false') where.Activo = false;

        // Rango de fechas de registro (días completos)
        const esFecha = (f?: string) => !!f && /^\d{4}-\d{2}-\d{2}$/.test(f);
        if (esFecha(filters.fechaDesde) || esFecha(filters.fechaHasta)) {
            where.FechaRegistro = {
                ...(esFecha(filters.fechaDesde) && { gte: new Date(`${filters.fechaDesde}T00:00:00.000Z`) }),
                ...(esFecha(filters.fechaHasta) && { lte: new Date(`${filters.fechaHasta}T23:59:59.999Z`) }),
            };
        }

        const sites = await this.prismaService.catSites.findMany({
            where,
            orderBy: { idSite: 'desc' }, // Mismo orden que la tabla
            include: {
                CatTiposUbicacion: true,
                CatUnidadesOperativas: true,
            },
        });

        type SiteExport = (typeof sites)[number];

        const siNo = (v?: boolean | null) => (v ? 'Sí' : 'No');
        const formatFecha = (fecha: Date | null) => {
            if (!fecha) return '';
            const [anio, mes, dia] = fecha.toISOString().split('T')[0].split('-');
            return `${dia}/${mes}/${anio}`;
        };

        const columns: ExcelColumn<SiteExport>[] = [
            { header: 'Nombre', key: 'nombre', width: 32, value: (s) => s.Descripcion },
            { header: 'Tipo de Ubicación', key: 'tipo', width: 20, value: (s) => s.CatTiposUbicacion?.Descripcion },
            {
                header: 'Unidad Operativa', key: 'unidad', width: 30,
                value: (s) => s.CatUnidadesOperativas
                    ? `${s.CatUnidadesOperativas.Codigo ? `[${s.CatUnidadesOperativas.Codigo}] ` : ''}${s.CatUnidadesOperativas.Nombre ?? ''}`
                    : '',
            },
            { header: 'Principal', key: 'principal', width: 11, value: (s) => siNo(s.EsPrincipal) },
            { header: 'Calle', key: 'calle', width: 30, value: (s) => s.Calle },
            { header: 'No. Exterior', key: 'noExt', width: 13, value: (s) => s.NoExterior },
            { header: 'No. Interior', key: 'noInt', width: 13, value: (s) => s.NoInterior },
            { header: 'Colonia', key: 'colonia', width: 26, value: (s) => s.Colonia },
            { header: 'Municipio / Alcaldía', key: 'municipio', width: 26, value: (s) => s.MunicipioDelegacion },
            { header: 'Estado', key: 'estado', width: 22, value: (s) => s.Estado },
            { header: 'Código Postal', key: 'cp', width: 14, value: (s) => s.CodigoPostal },
            { header: 'País', key: 'pais', width: 14, value: (s) => s.Pais },
            { header: 'Latitud', key: 'latitud', width: 14, value: (s) => (s.Latitud != null ? Number(s.Latitud) : '') },
            { header: 'Longitud', key: 'longitud', width: 14, value: (s) => (s.Longitud != null ? Number(s.Longitud) : '') },
            { header: 'Zona Fronteriza', key: 'zonaFronteriza', width: 15, value: (s) => siNo(s.ZonaFronteriza) },
            { header: 'Tipo de Asistencia', key: 'tipoAsistencia', width: 18, value: (s) => getCanalLabel(s.TipoAsistencia) },
            { header: 'Zona Horaria', key: 'zonaHoraria', width: 22, value: (s) => s.zonaHoraria },
            { header: 'Estatus', key: 'estatus', width: 12, value: (s) => (s.Activo ? 'Activa' : 'Inactiva') },
            { header: 'Fecha de Registro', key: 'fechaRegistro', width: 18, value: (s) => formatFecha(s.FechaRegistro) },
        ];

        return this.excelExportService.generate({
            sheetName: 'Ubicaciones',
            columns,
            rows: sites,
        });
    }

    // Obtiene una ubicación por ID
    async getLocationById(companyId: number, locationId: number, user: ActiveUserDto) {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }

        // Buscamos la ubicación verificando tenant y empresa
        const location = await this.prismaService.catSites.findFirst({
            where: {
                idSite: locationId,
                idEmpresa: companyId,
                idTenant: user.idTenant,
            },
            include: {
                // Relación a los DIDs activos de la sucursal
                CatSitesDids: {
                    where: { Activo: true },
                    select: {
                        idSiteDid: true,
                        Did: true,
                        Descripcion: true,
                        Activo: true,
                    },
                },
                RelSitesHorarios: {
                    where: { Activo: true },
                    select: { NombreHorario: true },
                },
            },
        });

        if (!location) {
            throw new NotFoundException('La ubicación especificada no existe.');
        }

        // Extraemos la lista en un array plano para el formulario del frontend
        const dids = location.CatSitesDids?.map((item: any) => item.Did) || [];
        const schedules = location.RelSitesHorarios?.map((item: any) => item.NombreHorario).filter(Boolean) || [];

        return {
            ...location,
            dids,
            schedules,
        };
    }

    // Crea una nueva ubicación
    async create(companyId: number, dto: CreateLocationDto, user: ActiveUserDto) {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }
        const idTenant = user.idTenant;

        const companyExists = await this.prismaService.catEmpresas.findUnique({
            where: { idEmpresa: companyId, idTenant: user.idTenant },
        });
        if (!companyExists) throw new NotFoundException('La empresa especificada no existe.');

        // Si enviaron unidad operativa, validamos que exista y pertenezca a la empresa
        if (dto.idUnidadOperativa) {
            const operatingUnitExists = await this.prismaService.catUnidadesOperativas.findFirst({
                where: {
                    idUnidadOperativa: dto.idUnidadOperativa,
                    idEmpresa: companyId,
                },
            });
            if (!operatingUnitExists) {
                throw new NotFoundException('La unidad operativa especificada no existe para esta empresa.');
            }
        }

        try {
            const newSite = await this.prismaService.$transaction(async (tx: any) => {
                const site = await tx.catSites.create({
                    data: {
                        idEmpresa: companyId,
                        idTenant,
                        idTipoUbicacion: dto.idTipoUbicacion,
                        idUnidadOperativa: dto.idUnidadOperativa || null,
                        Descripcion: dto.descripcion,
                        EsPrincipal: dto.esPrincipal === 1,
                        CodigoPostal: dto.codigoPostal,
                        Colonia: dto.colonia,
                        MunicipioDelegacion: dto.municipio,
                        Estado: dto.estado,
                        Calle: dto.calle,
                        NoExterior: dto.noExt,
                        NoInterior: dto.noInt || null,
                        Pais: dto.pais,
                        Latitud: dto.latitud,
                        Longitud: dto.longitud,
                        idRegistroPatronal: dto.idRegistroPatronal || null,
                        ZonaFronteriza: dto.zonaFronteriza === 1,
                        TipoAsistencia: dto.tipoAsistencia || null,
                        Activo: true,
                        FechaRegistro: new Date(),
                    },
                });

                // 1. Inserción de DIDs autorizados (solo si el método elegido es IVR)
                const didsModel = tx.catSitesDids || tx.CatSitesDids;
                const cleanDids = dto.tipoAsistencia === 'IVR' ? (dto.dids || []).filter(Boolean) : [];

                if (didsModel && cleanDids.length > 0) {
                    await didsModel.createMany({
                        data: cleanDids.map((numero: string) => ({
                            idTenant,
                            idEmpresa: companyId,
                            idSite: site.idSite,
                            Did: numero.trim(),
                            Activo: true,
                            FechaRegistro: new Date(),
                        })),
                    });
                }

                // 2. Inserción de Horarios autorizados en la ubicación (RelSitesHorarios)
                const schedulesModel = tx.relSitesHorarios || tx.RelSitesHorarios;
                const cleanHorarios = Array.isArray(dto.horarios)
                    ? [...new Set(dto.horarios.map((h: string) => h.trim()).filter(Boolean))]
                    : [];

                if (schedulesModel && cleanHorarios.length > 0) {
                    await schedulesModel.createMany({
                        data: cleanHorarios.map((nombre: string) => ({
                            idTenant,
                            idEmpresa: companyId,
                            idSite: site.idSite,
                            NombreHorario: nombre,
                            Activo: true,
                            FechaRegistro: new Date(),
                        })),
                        skipDuplicates: true,
                    });
                }

                const userFullName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || `Usuario #${user.id}`;
                const historyModel = tx.historicoMovimientos || tx.HistoricoMovimientos;

                if (historyModel) {
                    const asistenciaDesc = dto.tipoAsistencia ? ` (Método: ${dto.tipoAsistencia})` : ' (Sin asistencia)';
                    const schedulesDesc = cleanHorarios.length ? ` con ${cleanHorarios.length} horario(s)` : '';
                    const didsDesc = cleanDids.length ? ` con ${cleanDids.length} DID(s)` : '';

                    await historyModel.create({
                        data: {
                            idUsuario: user.id,
                            idEmpresa: companyId,
                            accion: 'CREAR',
                            tablaOrigen: 'CatSites',
                            idRegistro: String(site.idSite),
                            descripcion: `Ubicación "${site.Descripcion}" creada por ${userFullName}${asistenciaDesc}${didsDesc}${schedulesDesc}`,
                            fechaCreacion: new Date(),
                        },
                    });
                }

                return {
                    ...site,
                    dids: cleanDids,
                    horarios: cleanHorarios,
                };
            });

            return {
                success: true,
                message: 'Ubicación creada correctamente',
                data: newSite,
            };
        } catch (error) {
            this.logger.error(`Error al crear la ubicación: ${error.message}`, error.stack);
            throw new InternalServerErrorException('Error interno al registrar la ubicación.');
        }
    }

    // Actualiza una ubicación por ID
    async update(companyId: number, locationId: number, dto: UpdateLocationDto, user: ActiveUserDto) {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }
        const idTenant = user.idTenant;

        const locationExists = await this.prismaService.catSites.findFirst({
            where: {
                idSite: locationId,
                idEmpresa: companyId,
                idTenant,
            },
        });

        if (!locationExists) {
            throw new NotFoundException('La ubicación especificada no existe para esta empresa.');
        }

        if (dto.idUnidadOperativa) {
            const operatingUnitExists = await this.prismaService.catUnidadesOperativas.findFirst({
                where: {
                    idUnidadOperativa: dto.idUnidadOperativa,
                    idEmpresa: companyId,
                },
            });
            if (!operatingUnitExists) {
                throw new NotFoundException('La unidad operativa especificada no existe para esta empresa.');
            }
        }

        try {
            const updatedSite = await this.prismaService.$transaction(async (tx: any) => {
                const site = await tx.catSites.update({
                    where: { idSite: locationId },
                    data: {
                        Descripcion: dto.descripcion,
                        idTipoUbicacion: dto.idTipoUbicacion,
                        idUnidadOperativa: dto.idUnidadOperativa !== undefined ? (dto.idUnidadOperativa || null) : undefined,
                        EsPrincipal: dto.esPrincipal !== undefined ? dto.esPrincipal === 1 : undefined,
                        CodigoPostal: dto.codigoPostal,
                        Estado: dto.estado,
                        MunicipioDelegacion: dto.municipio,
                        Colonia: dto.colonia,
                        Calle: dto.calle,
                        NoExterior: dto.noExt,
                        NoInterior: dto.noInt || null,
                        Pais: dto.pais,
                        Latitud: dto.latitud,
                        Longitud: dto.longitud,
                        idRegistroPatronal: dto.idRegistroPatronal !== undefined ? (dto.idRegistroPatronal || null) : undefined,
                        ZonaFronteriza: dto.zonaFronteriza !== undefined ? dto.zonaFronteriza === 1 : undefined,
                        TipoAsistencia: dto.tipoAsistencia !== undefined ? (dto.tipoAsistencia || null) : undefined,
                    },
                });

                // 1. Sincronización de DIDs según el TipoAsistencia actual o enviado
                const didsModel = tx.catSitesDids || tx.CatSitesDids;
                let finalDids: string[] = [];

                if (didsModel) {
                    const resolvedTipoAsistencia = dto.tipoAsistencia !== undefined ? dto.tipoAsistencia : site.TipoAsistencia;

                    if (resolvedTipoAsistencia !== 'IVR') {
                        await didsModel.deleteMany({
                            where: { idSite: locationId },
                        });
                        finalDids = [];
                    } else if (Array.isArray(dto.dids)) {
                        const cleanDids = dto.dids.map((d: string) => d.trim()).filter(Boolean);
                        finalDids = cleanDids;

                        await didsModel.deleteMany({
                            where: {
                                idSite: locationId,
                                Did: { notIn: cleanDids },
                            },
                        });

                        if (cleanDids.length > 0) {
                            await didsModel.createMany({
                                data: cleanDids.map((numero: string) => ({
                                    idTenant,
                                    idEmpresa: companyId,
                                    idSite: locationId,
                                    Did: numero,
                                    Activo: true,
                                    FechaRegistro: new Date(),
                                })),
                                skipDuplicates: true,
                            });
                        }
                    } else {
                        const existing = await didsModel.findMany({
                            where: { idSite: locationId, Activo: true },
                            select: { Did: true },
                        });
                        finalDids = existing.map((e: any) => e.Did);
                    }
                }

                // 2. Sincronización de Horarios en RelSitesHorarios
                const schedulesModel = tx.relSitesHorarios || tx.RelSitesHorarios;
                let finalHorarios: string[] = [];

                if (schedulesModel) {
                    if (Array.isArray(dto.horarios)) {
                        const cleanHorarios = [...new Set(dto.horarios.map((h: string) => h.trim()).filter(Boolean))];
                        finalHorarios = cleanHorarios;

                        // Elimina los que ya no están en la lista seleccionada
                        await schedulesModel.deleteMany({
                            where: {
                                idSite: locationId,
                                NombreHorario: { notIn: cleanHorarios },
                            },
                        });

                        // Inserta los nuevos evitando duplicados
                        if (cleanHorarios.length > 0) {
                            await schedulesModel.createMany({
                                data: cleanHorarios.map((nombre: string) => ({
                                    idTenant,
                                    idEmpresa: companyId,
                                    idSite: locationId,
                                    NombreHorario: nombre,
                                    Activo: true,
                                    FechaRegistro: new Date(),
                                })),
                                skipDuplicates: true,
                            });
                        }
                    } else {
                        // Si no enviaron el campo horarios en el payload, se conservan los existentes
                        const existing = await schedulesModel.findMany({
                            where: { idSite: locationId, Activo: true },
                            select: { NombreHorario: true },
                        });
                        finalHorarios = existing.map((e: any) => e.NombreHorario);
                    }
                }

                const userFullName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || `Usuario #${user.id}`;
                const historyModel = tx.historicoMovimientos || tx.HistoricoMovimientos;

                if (historyModel) {
                    const asistenciaDesc = site.TipoAsistencia ? ` (Método: ${site.TipoAsistencia})` : ' (Sin asistencia)';
                    await historyModel.create({
                        data: {
                            idUsuario: user.id,
                            idEmpresa: companyId,
                            accion: 'EDITAR',
                            tablaOrigen: 'CatSites',
                            idRegistro: String(locationId),
                            descripcion: `Ubicación "${site.Descripcion}" actualizada por ${userFullName}${asistenciaDesc}`,
                            fechaCreacion: new Date(),
                        },
                    });
                }

                return {
                    ...site,
                    dids: finalDids,
                    horarios: finalHorarios,
                };
            });

            return {
                success: true,
                message: 'Ubicación actualizada correctamente',
                data: updatedSite,
            };
        } catch (error) {
            this.logger.error(`Error al actualizar la ubicación ${locationId}: ${error.message}`, error.stack);
            throw new InternalServerErrorException('Error interno al intentar guardar los cambios de la ubicación.');
        }
    }

    // Actualiza el estatus de una ubicación
    async changeStatus(companyId: number, id: number, active: boolean, user: ActiveUserDto) {
        if (!user.idTenant) {          // <-- nuevo
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }
        const idTenant = user.idTenant;   // <-- nuevo

        const locationExists = await this.prismaService.catSites.findFirst({
            where: {
                idSite: id,
                idEmpresa: companyId,
                idTenant,   // <-- nuevo
            },
        });

        if (!locationExists) {
            throw new NotFoundException('La ubicación especificada no existe para esta empresa.');
        }

        try {
            await this.prismaService.$transaction(async (tx: any) => {
                await tx.catSites.update({
                    where: { idSite: id, idEmpresa: companyId },   // idTenant ya validado en el findFirst de arriba
                    data: {
                        Activo: active,
                    },
                });

                const userFullName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || `Usuario #${user.id}`;
                const historyModel = tx.historicoMovimientos || tx.HistoricoMovimientos;

                if (historyModel) {
                    await historyModel.create({
                        data: {
                            idUsuario: user.id,
                            idEmpresa: companyId,
                            accion: active ? 'REACTIVAR' : 'DESACTIVAR',
                            tablaOrigen: 'CatSites',
                            idRegistro: String(id),
                            descripcion: `Ubicación "${locationExists.Descripcion}" ${active ? 'reactivada' : 'desactivada'} por ${userFullName}`,
                            fechaCreacion: new Date(),
                        },
                    });
                }
            });

            return {
                success: true,
                message: active ? 'Ubicación activada correctamente' : 'Ubicación desactivada correctamente',
            };
        } catch (error) {
            this.logger.error(`Error al cambiar estatus de la ubicación ${id}: ${error.message}`, error.stack);
            throw new InternalServerErrorException('Error al actualizar el estatus de la ubicación');
        }
    }

    // Genera una plantilla masiva de ubicaciones, registros patronales y unidades operativas
    async generateBulkTemplate(companyId: number, activeUser: ActiveUserDto): Promise<Buffer> {
        if (!activeUser.idTenant) throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');

        // Consultar Registros Patronales, Unidades, Tipos de Ubicación y Datos de la Empresa
        const [empresa, registrosExistentes, unidadesExistentes, tiposUbicacion] = await Promise.all([
            this.prismaService.catEmpresas.findUnique({
                where: { idEmpresa: companyId, idTenant: activeUser.idTenant },
                select: { razon_social: true, nombre_comercial: true },
            }),
            this.prismaService.catRegistrosPatronales.findMany({
                where: { idEmpresa: companyId, idTenant: activeUser.idTenant, Activo: true },
                select: { RegistroPatronal: true, RazonSocial: true, ClaseRiesgo: true, PrimaRiesgo: true },
                orderBy: { RegistroPatronal: 'asc' },
            }),
            this.prismaService.catUnidadesOperativas.findMany({
                where: { idEmpresa: companyId, idTenant: activeUser.idTenant, Activo: true },
                select: { Codigo: true, Nombre: true, Descripcion: true, EsExterna: true },
                orderBy: { Nombre: 'asc' },
            }),
            this.prismaService.catTiposUbicacion.findMany({
                where: { Activo: true },
                select: { idTipoUbicacion: true, Codigo: true, Descripcion: true },
                orderBy: { idTipoUbicacion: 'asc' },
            }),
        ]);

        const tiposAsistencia = Object.values(CatSites_TipoAsistencia);
        const listaTiposAsistencia = tiposAsistencia.join(',');

        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Talent Core';
        workbook.created = new Date();

        const styleHeader = (row: ExcelJS.Row, colorHex: string = 'FF1E293B') => {
            row.height = 28;
            row.eachCell((cell) => {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colorHex } };
                cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
                cell.alignment = { vertical: 'middle', horizontal: 'center' };
            });
        };

        const cleanDecimalValue = (val: any): number => {
            if (val === null || val === undefined) return 0.54355;
            const strVal = String(val).replace(/["'\s]/g, '').trim();
            const num = parseFloat(strVal);
            return isNaN(num) ? 0.54355 : num;
        };

        // ── HOJA 0: CATÁLOGOS DEL SISTEMA (OCULTA) ──
        const sheetCat = workbook.addWorksheet('Catalogos');
        sheetCat.state = 'veryHidden';
        sheetCat.getCell('A1').value = 'TiposUbicacion';
        tiposUbicacion.forEach((t, idx) => {
            sheetCat.getCell(`A${idx + 2}`).value = t.Descripcion;
        });
        const totalTiposUbicacion = tiposUbicacion.length;

        // ── HOJA 1: REGISTROS PATRONALES ──
        const sheetRP = workbook.addWorksheet('Registros Patronales');
        sheetRP.columns = [
            { header: 'Registro Patronal (11 dígitos) *', key: 'rp', width: 30 },
            { header: 'Razón Social / Empresa *', key: 'razonSocial', width: 35 },
            { header: 'Clase de Riesgo (Clase I a V) *', key: 'claseRiesgo', width: 30 },
            { header: 'Prima de Riesgo (%) *', key: 'primaRiesgo', width: 22, style: { numFmt: '0.00000' } },
        ];
        styleHeader(sheetRP.getRow(1), 'FF7C3AED'); // Violeta

        registrosExistentes.forEach((rp) => {
            sheetRP.addRow({
                rp: String(rp.RegistroPatronal || '').replace(/["'\s]/g, '').trim(),
                razonSocial: String(rp.RazonSocial || '').replace(/["']/g, '').trim(),
                claseRiesgo: String(rp.ClaseRiesgo || '').replace(/["']/g, '').trim(),
                primaRiesgo: cleanDecimalValue(rp.PrimaRiesgo),
            });
        });

        if (registrosExistentes.length === 0) {
            const sampleRP = sheetRP.addRow({
                rp: 'Y6412345101',
                razonSocial: empresa?.razon_social || 'EMPRESA DEMO S.A. DE C.V.',
                claseRiesgo: 'Clase I',
                primaRiesgo: 0.54355,
            });
            sampleRP.font = { italic: true, color: { argb: 'FF64748B' } };
        }

        // ── HOJA 2: UNIDADES OPERATIVAS ──
        const sheetUO = workbook.addWorksheet('Unidades Operativas');
        sheetUO.columns = [
            { header: 'Código *', key: 'codigo', width: 20 },
            { header: 'Nombre de la Unidad *', key: 'nombre', width: 35 },
            { header: 'Descripción', key: 'descripcion', width: 35 },
            { header: '¿Es Externa? (SI / NO) *', key: 'esExterna', width: 24 },
            { header: 'Responsable Contacto', key: 'responsable', width: 28 },
            { header: 'Teléfono Contacto', key: 'telefono', width: 20 },
            { header: 'Correo Contacto', key: 'correo', width: 30 },
        ];
        styleHeader(sheetUO.getRow(1), 'FF2563EB'); // Azul

        unidadesExistentes.forEach((uo) => {
            sheetUO.addRow({
                codigo: uo.Codigo || '',
                nombre: uo.Nombre,
                descripcion: uo.Descripcion || '',
                esExterna: uo.EsExterna ? 'SI' : 'NO',
                responsable: '',
                telefono: '',
                correo: '',
            });
        });

        if (unidadesExistentes.length === 0) {
            const sampleUO = sheetUO.addRow({
                codigo: 'UO-CORP',
                nombre: 'Operaciones y Desarrollo',
                descripcion: 'Unidad encargada de corporativo central',
                esExterna: 'NO',
                responsable: 'Lic. Juan Pérez',
                telefono: '5512345678',
                correo: 'operaciones@empresa.com',
            });
            sampleUO.font = { italic: true, color: { argb: 'FF64748B' } };
        }

        // ── HOJA 3: UBICACIONES (CENTROS DE TRABAJO) ──
        const sheetSites = workbook.addWorksheet('Ubicaciones');
        sheetSites.columns = [
            { header: 'Nombre de la Ubicación *', key: 'descripcion', width: 30 },
            { header: 'Tipo de Ubicación *', key: 'tipoUbicacion', width: 32 }, // 👈 Columna nueva (Columna B)
            { header: '¿Es Sede Principal? (SI / NO) *', key: 'esPrincipal', width: 28 },
            { header: 'Registro Patronal Asignado *', key: 'registroPatronal', width: 32 },
            { header: 'Unidad Operativa (Opcional)', key: 'unidadOperativa', width: 32 },
            { header: 'Método Asistencia', key: 'tipoAsistencia', width: 44 },
            { header: 'Código Postal *', key: 'codigoPostal', width: 16 },
            { header: 'Estado *', key: 'estado', width: 22 },
            { header: 'Municipio / Delegación *', key: 'municipio', width: 26 },
            { header: 'Colonia *', key: 'colonia', width: 26 },
            { header: 'Calle *', key: 'calle', width: 30 },
            { header: 'No. Exterior *', key: 'noExt', width: 16 },
            { header: 'No. Interior', key: 'noInt', width: 16 },
            { header: 'País *', key: 'pais', width: 16 },
            { header: 'Zona Fronteriza (SI / NO)', key: 'zonaFronteriza', width: 25 },
        ];
        styleHeader(sheetSites.getRow(1), 'FF0D9488'); // Teal

        const primerRP = registrosExistentes[0]?.RegistroPatronal
            ? String(registrosExistentes[0].RegistroPatronal).replace(/["'\s]/g, '').trim()
            : 'Y6412345101';

        const sampleSite = sheetSites.addRow({
            descripcion: 'CORPORATIVO CENTRAL',
            tipoUbicacion: tiposUbicacion[0]?.Descripcion || 'CORPORATIVO / OFICINA PRINCIPAL',
            esPrincipal: 'SI',
            registroPatronal: primerRP,
            unidadOperativa: unidadesExistentes[0]?.Nombre || 'Operaciones y Desarrollo',
            tipoAsistencia: 'APP_MOVIL',
            codigoPostal: '01210',
            estado: 'Ciudad de México',
            municipio: 'Álvaro Obregón',
            colonia: 'Santa Fe',
            calle: 'Av. Prolongación Paseo de la Reforma',
            noExt: '1200',
            noInt: 'Piso 5',
            pais: 'México',
            zonaFronteriza: 'NO',
        });
        sampleSite.font = { italic: true, color: { argb: 'FF64748B' } };

        // Validaciones desplegables en cascada
        for (let row = 2; row <= 300; row++) {
            // Columna B: Tipo de Ubicación (Apunta a hoja Catalogos)
            if (totalTiposUbicacion > 0) {
                sheetSites.getCell(`B${row}`).dataValidation = {
                    type: 'list',
                    allowBlank: false,
                    formulae: [`Catalogos!$A$2:$A$${totalTiposUbicacion + 1}`],
                    showErrorMessage: true,
                    errorTitle: 'Tipo de Ubicación inválido',
                    error: 'Selecciona un Tipo de Ubicación válido de la lista.',
                };
            }

            // Columna C: ¿Es Principal?
            sheetSites.getCell(`C${row}`).dataValidation = {
                type: 'list',
                allowBlank: false,
                formulae: ['"SI,NO"'],
            };

            // Columna D: Registro Patronal (Apunta a la Hoja Registros Patronales)
            sheetSites.getCell(`D${row}`).dataValidation = {
                type: 'list',
                allowBlank: false,
                formulae: ["'Registros Patronales'!$A$2:$A$100"],
                showErrorMessage: true,
                errorTitle: 'Registro Patronal inválido',
                error: 'Selecciona un Registro Patronal cargado en la primera pestaña.',
            };

            // Columna E: Unidad Operativa (Apunta a Unidades Operativas)
            sheetSites.getCell(`E${row}`).dataValidation = {
                type: 'list',
                allowBlank: true,
                formulae: ["'Unidades Operativas'!$B$2:$B$100"],
                showErrorMessage: true,
                errorTitle: 'Unidad Operativa inválida',
                error: 'Selecciona una Unidad Operativa de la segunda pestaña.',
            };

            // Columna F: Tipo Asistencia
            sheetSites.getCell(`F${row}`).dataValidation = {
                type: 'list',
                allowBlank: true,
                formulae: [`"${listaTiposAsistencia}"`],
                showErrorMessage: true,
                errorTitle: 'Tipo de Asistencia inválido',
                error: 'Selecciona un Tipo de Asistencia válido de la lista.',
            };

            // Columna O: Zona Fronteriza
            sheetSites.getCell(`O${row}`).dataValidation = {
                type: 'list',
                allowBlank: true,
                formulae: ['"SI,NO"'],
            };
        }

        const uint8Array = await workbook.xlsx.writeBuffer();
        return Buffer.from(uint8Array);
    }

    // Procesa un archivo masivo de ubicaciones, registros patronales y unidades operativas
    async processBulkLocations(companyId: number, file: Express.Multer.File, activeUser: ActiveUserDto) {
        if (!activeUser.idTenant) throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        const idTenant = activeUser.idTenant;

        const companyExists = await this.prismaService.catEmpresas.findUnique({
            where: { idEmpresa: companyId, idTenant },
            select: { idEmpresa: true, razon_social: true },
        });
        if (!companyExists) throw new NotFoundException('La empresa especificada no existe.');

        const workbook = new ExcelJS.Workbook();
        try {
            await workbook.xlsx.load(file.buffer as any);
        } catch {
            throw new BadRequestException('El archivo Excel es inválido o está dañado.');
        }

        const sheetRP = workbook.getWorksheet('Registros Patronales') || workbook.worksheets[0];
        const sheetUO = workbook.getWorksheet('Unidades Operativas') || workbook.worksheets[1];
        const sheetSites = workbook.getWorksheet('Ubicaciones') || workbook.worksheets[2];

        if (!sheetSites) throw new BadRequestException('El archivo debe contener al menos la hoja "Ubicaciones".');

        const errors: { row: number; error: string }[] = [];
        let createdRP = 0;
        let createdUO = 0;
        let createdSites = 0;
        let skippedSites = 0;

        const normalizeDescription = (value: string) =>
            value
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/\s+/g, ' ')
                .trim()
                .toUpperCase();

        const validAttendanceTypes = new Set<string>(Object.values(CatSites_TipoAsistencia));
        const normalizeTipoAsistencia = (raw: string): CatSites_TipoAsistencia | null => {
            if (!raw) return null;
            const cleaned = raw
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/[\s-]+/g, '_')
                .trim()
                .toUpperCase();

            if (cleaned === 'APP_MOVIL' || cleaned === 'APPMOVIL' || cleaned === 'MOVIL') {
                return CatSites_TipoAsistencia.APP_MOVIL;
            }
            if (cleaned === 'BIOMETRICO' || cleaned === 'HUELLA' || cleaned === 'FACIAL') {
                return CatSites_TipoAsistencia.BIOMETRICO;
            }
            if (cleaned === 'IVR' || cleaned === 'TELEFONIA_IVR' || cleaned === 'TELEFONIA') {
                return CatSites_TipoAsistencia.IVR;
            }
            if (cleaned === 'NFC' || cleaned === 'TARJETA_NFC') {
                return CatSites_TipoAsistencia.NFC;
            }
            if (cleaned === 'KIOSCO' || cleaned === 'TABLET') {
                return CatSites_TipoAsistencia.KIOSCO;
            }

            return validAttendanceTypes.has(cleaned) ? (cleaned as CatSites_TipoAsistencia) : null;
        };

        // Mapas para resolver referencias FK por texto
        const rpMap = new Map<string, number>(); // ClaveRP (uppercase) -> idRegistroPatronal
        const uoMap = new Map<string, number>(); // NombreUO (lowercase) -> idUnidadOperativa
        const existingSiteNames = new Set<string>(); // Descripcion normalizada -> ya existe en CatSites

        // Precargar registros, unidades, ubicaciones y tipos de ubicación existentes
        const [existingRPs, existingUOs, existingSites, tiposUbicacion] = await Promise.all([
            this.prismaService.catRegistrosPatronales.findMany({
                where: { idEmpresa: companyId, idTenant },
                select: { idRegistroPatronal: true, RegistroPatronal: true },
            }),
            this.prismaService.catUnidadesOperativas.findMany({
                where: { idEmpresa: companyId, idTenant },
                select: { idUnidadOperativa: true, Nombre: true },
            }),
            this.prismaService.catSites.findMany({
                where: { idEmpresa: companyId, idTenant },
                select: { Descripcion: true },
            }),
            this.prismaService.catTiposUbicacion.findMany({
                where: { Activo: true },
                select: { idTipoUbicacion: true, Descripcion: true },
            }),
        ]);

        existingRPs.forEach((rp) => rpMap.set(rp.RegistroPatronal.replace(/["'\s]/g, '').toUpperCase().trim(), rp.idRegistroPatronal));
        existingUOs.forEach((uo) => uoMap.set(uo.Nombre.toLowerCase().trim(), uo.idUnidadOperativa));
        existingSites.forEach((site) => {
            if (site.Descripcion) {
                existingSiteNames.add(normalizeDescription(site.Descripcion));
            }
        });

        const tipoUbicacionMap = new Map<string, number>();
        tiposUbicacion.forEach((t) => {
            tipoUbicacionMap.set(t.Descripcion.toLowerCase().trim(), t.idTipoUbicacion);
        });
        const fallbackTipoId = tiposUbicacion[0]?.idTipoUbicacion || 1;

        // ─────────────────────────────────────────────────────────────
        // PASO 1: PROCESAR HOJA DE REGISTROS PATRONALES
        // ─────────────────────────────────────────────────────────────
        if (sheetRP) {
            for (let rowNumber = 2; rowNumber <= sheetRP.rowCount; rowNumber++) {
                const row = sheetRP.getRow(rowNumber);
                const rawRP = row.getCell(1).text?.replace(/["'\s]/g, '').trim().toUpperCase();
                const rawRazonSocial = row.getCell(2).text?.replace(/["']/g, '').trim() || companyExists.razon_social;
                const rawClase = row.getCell(3).text?.replace(/["']/g, '').trim();
                const rawPrima = row.getCell(4).text?.replace(/["'\s]/g, '').trim();

                if (!rawRP) continue;

                const primaLimpia = (!rawPrima || isNaN(Number(rawPrima))) ? '0.54355' : rawPrima;

                if (!rpMap.has(rawRP)) {
                    try {
                        const nuevoRP = await this.prismaService.catRegistrosPatronales.create({
                            data: {
                                idEmpresa: companyId,
                                idTenant,
                                RegistroPatronal: rawRP,
                                RazonSocial: rawRazonSocial.toUpperCase().trim(),
                                ClaseRiesgo: rawClase || 'Clase I',
                                PrimaRiesgo: primaLimpia,
                                Activo: true,
                            },
                        });
                        rpMap.set(rawRP, nuevoRP.idRegistroPatronal);
                        createdRP++;
                    } catch (err: any) {
                        errors.push({
                            row: rowNumber,
                            error: `[Reg. Patronal ${rawRP}]: ${err.message || 'Error al registrar'}`,
                        });
                    }
                }
            }
        }

        // ─────────────────────────────────────────────────────────────
        // PASO 2: PROCESAR HOJA DE UNIDADES OPERATIVAS
        // ─────────────────────────────────────────────────────────────
        if (sheetUO) {
            for (let rowNumber = 2; rowNumber <= sheetUO.rowCount; rowNumber++) {
                const row = sheetUO.getRow(rowNumber);
                const rawCodigo = row.getCell(1).text?.replace(/["']/g, '').trim().toUpperCase();
                const rawNombre = row.getCell(2).text?.replace(/["']/g, '').trim();
                const rawDesc = row.getCell(3).text?.replace(/["']/g, '').trim() || null;
                const rawEsExterna = row.getCell(4).text?.replace(/["']/g, '').trim().toUpperCase() === 'SI';
                const rawResp = row.getCell(5).text?.replace(/["']/g, '').trim() || null;
                const rawTel = row.getCell(6).text?.replace(/["']/g, '').trim() || null;
                const rawCorreo = row.getCell(7).text?.replace(/["']/g, '').trim() || null;

                if (!rawNombre) continue;

                const normalizedNombre = rawNombre.toLowerCase().trim();
                if (!uoMap.has(normalizedNombre)) {
                    try {
                        const nuevaUO = await this.prismaService.catUnidadesOperativas.create({
                            data: {
                                idEmpresa: companyId,
                                idTenant,
                                Codigo: rawCodigo || null,
                                Nombre: rawNombre,
                                Descripcion: rawDesc,
                                EsExterna: rawEsExterna,
                                ResponsableContacto: rawResp,
                                TelefonoContacto: rawTel,
                                CorreoContacto: rawCorreo,
                                Activo: true,
                            },
                        });
                        uoMap.set(normalizedNombre, nuevaUO.idUnidadOperativa);
                        createdUO++;
                    } catch (err: any) {
                        errors.push({
                            row: rowNumber,
                            error: `[Unidad ${rawNombre}]: ${err.message || 'Error al registrar'}`,
                        });
                    }
                }
            }
        }

        // ─────────────────────────────────────────────────────────────
        // PASO 3: PROCESAR HOJA DE UBICACIONES
        // ─────────────────────────────────────────────────────────────
        const userFullName = `${activeUser.first_name || ''} ${activeUser.last_name || ''}`.trim() || `Usuario #${activeUser.id}`;

        for (let rowNumber = 2; rowNumber <= sheetSites.rowCount; rowNumber++) {
            const row = sheetSites.getRow(rowNumber);

            const descripcion = row.getCell(1).text?.replace(/["']/g, '').trim();
            const rawTipoUbicacion = row.getCell(2).text?.replace(/["']/g, '').toLowerCase().trim(); // Columna B
            const esPrincipal = row.getCell(3).text?.replace(/["']/g, '').trim().toUpperCase() === 'SI'; // Columna C
            const rawRP = row.getCell(4).text?.replace(/["'\s]/g, '').trim().toUpperCase();            // Columna D
            const rawUO = row.getCell(5).text?.replace(/["']/g, '').trim().toLowerCase();            // Columna E
            const rawTipoAsistencia = row.getCell(6).text?.replace(/["']/g, '').trim();               // Columna F
            const codigoPostal = row.getCell(7).text?.replace(/["']/g, '').trim();
            const estado = row.getCell(8).text?.replace(/["']/g, '').trim();
            const municipio = row.getCell(9).text?.replace(/["']/g, '').trim();
            const colonia = row.getCell(10).text?.replace(/["']/g, '').trim();
            const calle = row.getCell(11).text?.replace(/["']/g, '').trim();
            const noExt = row.getCell(12).text?.replace(/["']/g, '').trim();
            const noInt = row.getCell(13).text?.replace(/["']/g, '').trim() || null;
            const pais = row.getCell(14).text?.replace(/["']/g, '').trim() || 'México';
            const zonaFronteriza = row.getCell(15).text?.replace(/["']/g, '').trim().toUpperCase() === 'SI';

            // Si la fila está vacía, la omitimos
            if (!descripcion && !codigoPostal && !calle) continue;

            // Validaciones obligatorias de ubicación
            if (!descripcion) {
                errors.push({ row: rowNumber, error: '[Ubicaciones]: El nombre de la ubicación es obligatorio.' });
                continue;
            }

            // Omitir duplicados por descripción (ya existentes en BD o repetidos en el mismo Excel)
            const normalizedDesc = normalizeDescription(descripcion);
            if (existingSiteNames.has(normalizedDesc)) {
                skippedSites++;
                errors.push({
                    row: rowNumber,
                    error: `[Ubicación ${descripcion}]: Omitida por duplicado (ya existe una ubicación con ese nombre).`,
                });
                continue;
            }

            // Alerta defensiva si las columnas quedaron corridas
            if (rawRP === 'SI' || rawRP === 'NO') {
                errors.push({
                    row: rowNumber,
                    error: `[Ubicación ${descripcion}]: La columna de Registro Patronal tiene "${rawRP}". Verifica que esté alineado a partir del nuevo campo 'Tipo de Ubicación'.`,
                });
                continue;
            }

            if (!codigoPostal || !estado || !municipio || !colonia || !calle || !noExt) {
                errors.push({ row: rowNumber, error: `[Ubicación ${descripcion}]: Faltan campos obligatorios del domicilio.` });
                continue;
            }

            // Resolver FK de Tipo de Ubicación
            const idTipoUbicacion = tipoUbicacionMap.get(rawTipoUbicacion) || fallbackTipoId;

            // Resolver FK de Registro Patronal
            const idRegistroPatronal = rawRP ? rpMap.get(rawRP) || null : null;
            if (rawRP && !idRegistroPatronal) {
                errors.push({ row: rowNumber, error: `[Ubicación ${descripcion}]: El Registro Patronal "${rawRP}" no existe ni pudo ser creado.` });
                continue;
            }

            // Resolver FK de Unidad Operativa
            const idUnidadOperativa = rawUO ? uoMap.get(rawUO) || null : null;

            // Resolver y validar Tipo Asistencia
            const tipoAsistencia = normalizeTipoAsistencia(rawTipoAsistencia);
            if (rawTipoAsistencia && !tipoAsistencia) {
                this.logger.warn(
                    `Fila ${rowNumber} (${descripcion}): TipoAsistencia "${rawTipoAsistencia}" no reconocido; se guardará como null.`,
                );
            }

            let coordenadas: any = null;

            try {
                coordenadas = await this.googleMapsService.geocodeAddress(
                    calle,
                    noExt,
                    noInt,
                    colonia,
                    codigoPostal,
                    municipio,
                    estado,
                    pais || 'México',
                );
            } catch (error: any) {
                errors.push({ row: rowNumber, error: `[Geolocalización]: ${error.message}` });
            }

            try {
                await this.prismaService.$transaction(async (tx: any) => {
                    const site = await tx.catSites.create({
                        data: {
                            idEmpresa: companyId,
                            idTenant,
                            idTipoUbicacion,
                            idUnidadOperativa,
                            Descripcion: descripcion,
                            EsPrincipal: esPrincipal,
                            CodigoPostal: codigoPostal,
                            Colonia: colonia,
                            MunicipioDelegacion: municipio,
                            Estado: estado,
                            Calle: calle,
                            NoExterior: noExt,
                            NoInterior: noInt,
                            Pais: pais,
                            Latitud: coordenadas?.latitud ?? null,
                            Longitud: coordenadas?.longitud ?? null,
                            idRegistroPatronal,
                            ZonaFronteriza: zonaFronteriza,
                            TipoAsistencia: tipoAsistencia,
                            Activo: true,
                            FechaRegistro: new Date(),
                        },
                    });

                    // Registro en histórico de movimientos
                    const historyModel = tx.historicoMovimientos || tx.HistoricoMovimientos;
                    if (historyModel) {
                        await historyModel.create({
                            data: {
                                idUsuario: activeUser.id,
                                idEmpresa: companyId,
                                accion: 'CREAR',
                                tablaOrigen: 'CatSites',
                                idRegistro: String(site.idSite),
                                descripcion: `Ubicación "${descripcion}" creada mediante carga masiva por ${userFullName}`,
                                fechaCreacion: new Date(),
                            },
                        });
                    }
                });

                existingSiteNames.add(normalizedDesc);
                createdSites++;
            } catch (err: any) {
                errors.push({
                    row: rowNumber,
                    error: `[Ubicación ${descripcion}]: ${err.message || 'Error al insertar la ubicación'}`,
                });
            }
        }

        return {
            success: true,
            message: `Carga completada: ${createdSites} ubicaciones creadas (${skippedSites} omitidas por duplicado), ${createdRP} registros patronales y ${createdUO} unidades operativas procesadas.`,
            successCount: createdSites,
            totalProcessed: createdSites + skippedSites + errors.length,
            details: { createdSites, skippedSites, createdRP, createdUO },
            errors,
        };
    }

    async getLocationSchedules(companyId: number, locationId: number, activeUser: ActiveUserDto) {
        if (!activeUser.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }

        // 1. Obtenemos los nombres de horarios vinculados a la sucursal
        const location = await this.prismaService.catSites.findFirst({
            where: {
                idSite: locationId,
                idEmpresa: companyId,
                idTenant: activeUser.idTenant,
            },
            include: {
                RelSitesHorarios: {
                    where: { Activo: true },
                    select: { NombreHorario: true },
                },
            },
        });

        if (!location) {
            throw new NotFoundException('La ubicación especificada no existe.');
        }

        const scheduleNames = (location.RelSitesHorarios || [])
            .map((item) => item.NombreHorario)
            .filter((name): name is string => Boolean(name));

        if (scheduleNames.length === 0) {
            return [];
        }

        // 2. Consultamos directamente CatHorarios con los nombres asignados
        const records = await this.prismaService.catHorarios.findMany({
            where: {
                Nombre: { in: scheduleNames },
                idTenant: activeUser.idTenant,
                Activo: true,
            },
            orderBy: { idHorario: 'asc' },
        });

        // Helper para formatear horas a "HH:mm" (idéntico a getSchedule de Puestos)
        const formatearHora = (fecha: Date | string | null): string => {
            if (!fecha) return '';
            if (typeof fecha === 'string') {
                return fecha.length >= 5 ? fecha.substring(0, 5) : fecha;
            }
            const d = new Date(fecha);
            const horas = String(d.getUTCHours()).padStart(2, '0');
            const minutos = String(d.getUTCMinutes()).padStart(2, '0');
            return `${horas}:${minutos}`;
        };

        // 3. Agrupamos los registros por el campo Nombre
        const agrupados = new Map<string, Array<{ dia: string; horaEntrada: string; horaSalida: string }>>();

        for (const item of records) {
            if (!agrupados.has(item.Nombre)) {
                agrupados.set(item.Nombre, []);
            }

            agrupados.get(item.Nombre)!.push({
                dia: item.DiaSemana ?? '',
                horaEntrada: formatearHora(item.HoraEntrada),
                horaSalida: formatearHora(item.HoraSalida),
            });
        }

        // 4. Retornamos la lista con la misma estructura requerida por el frontend
        return Array.from(agrupados.entries()).map(([nombre, horariosList]) => ({
            nombre,
            horariosList,
        }));
    }

    // Obtiene todos los empleados asignados a una ubicación (site) específica
    async getLocationEmployees(
        companyId: number,
        locationId: number,
        user: ActiveUserDto,
        search?: string,
        status?: string,
    ) {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }

        // Validar que el site exista y pertenezca a la empresa y tenant
        const site = await this.prismaService.catSites.findFirst({
            where: {
                idSite: locationId,
                idEmpresa: companyId,
                idTenant: user.idTenant,
            },
            select: {
                idSite: true,
                Descripcion: true,
                Activo: true,
            },
        });

        if (!site) {
            throw new NotFoundException(`No se encontró la ubicación con ID ${locationId}.`);
        }

        const normalizedStatus = status?.trim().toUpperCase();
        let activoFilter: boolean | undefined;

        if (
            normalizedStatus === 'ACTIVOS' ||
            normalizedStatus === 'ACTIVE' ||
            normalizedStatus === '1' ||
            normalizedStatus === 'TRUE'
        ) {
            activoFilter = true;
        } else if (
            normalizedStatus === 'INACTIVOS' ||
            normalizedStatus === 'INACTIVE' ||
            normalizedStatus === '0' ||
            normalizedStatus === 'FALSE'
        ) {
            activoFilter = false;
        }

        const where: Prisma.EmpleadosWhereInput = {
            idSite: locationId,
            idEmpresa: companyId,
            idTenant: user.idTenant,
            ...(activoFilter !== undefined ? { activo: activoFilter } : {}),
        };

        if (search && search.trim() !== '') {
            const term = search.trim();
            where.OR = [
                { numeroEmpleado: { contains: term } },
                { nombre: { contains: term } },
                { primerApellido: { contains: term } },
                { segundoApellido: { contains: term } },
                { correo: { contains: term } },
            ];
        }

        const employees = await this.prismaService.empleados.findMany({
            where,
            orderBy: [
                { primerApellido: 'asc' },
                { segundoApellido: 'asc' },
                { nombre: 'asc' },
            ],
            select: {
                idEmpleado: true,
                numeroEmpleado: true,
                nombre: true,
                primerApellido: true,
                segundoApellido: true,
                correo: true,
                telefonoMovil: true,
                idPuesto: true,
                idUsuario: true,
                fechaIngreso: true,
                activo: true,
                CatPuestos: {
                    select: {
                        idPuesto: true,
                        NombrePuesto: true,
                    },
                },
            },
        });

        return {
            site,
            total: employees.length,
            employees: employees.map((emp) => ({
                idEmpleado: emp.idEmpleado,
                numeroEmpleado: emp.numeroEmpleado,
                nombreCompleto: [emp.nombre, emp.primerApellido, emp.segundoApellido]
                    .filter(Boolean)
                    .join(' ')
                    .trim(),
                nombre: emp.nombre,
                primerApellido: emp.primerApellido,
                segundoApellido: emp.segundoApellido,
                correo: emp.correo,
                telefonoMovil: emp.telefonoMovil,
                puesto: emp.CatPuestos?.NombrePuesto ?? null,
                idPuesto: emp.idPuesto,
                tieneUsuario: Boolean(emp.idUsuario),
                fechaIngreso: emp.fechaIngreso,
                activo: emp.activo,
            })),
        };
    }

    // -----------------------------------------------------------------------------
    // HELPERS 
    // -----------------------------------------------------------------------------


    /**
     * Regulariza las coordenadas de ubicaciones existentes.
     *
     * Busca CatSites que tengan latitud o longitud faltante,
     * pero que cuenten con domicilio suficiente para geolocalizarse.
     *
     * Solo modifica registros de la empresa y tenant indicados.
     */
    async geocodeMissingCoordinates(
        companyId: number,
        user: ActiveUserDto,
    ) {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }

        const idTenant = Number(user.idTenant);

        const resultado = {
            success: true,
            message: '',
            totalEncontradas: 0,
            procesadas: 0,
            actualizadas: 0,
            sinResultados: 0,
            errores: [] as Array<{
                idSite: number;
                descripcion: string;
                error: string;
            }>,
        };

        // Pausa breve entre solicitudes para no saturar Google.
        const esperar = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
        let ultimoId = 0;

        try {
            while (true) {
                // Procesamos en bloques para no cargar todos los registros
                // en memoria al mismo tiempo.
                const sites = await this.prismaService.catSites.findMany({
                    where: {
                        idEmpresa: companyId,
                        idTenant,
                        idSite: { gt: ultimoId },

                        // Incluye registros con ambas coordenadas faltantes
                        // y también aquellos que solo tengan una.
                        OR: [
                            { Latitud: null },
                            { Longitud: null },
                        ],

                        // Debe existir información básica del domicilio.
                        Calle: { not: '' },
                        MunicipioDelegacion: { not: '' },
                        Estado: { not: '' },
                    },
                    select: {
                        idSite: true,
                        Descripcion: true,
                        Calle: true,
                        NoExterior: true,
                        NoInterior: true,
                        Colonia: true,
                        CodigoPostal: true,
                        MunicipioDelegacion: true,
                        Estado: true,
                        Pais: true,
                    },
                    orderBy: {
                        idSite: 'asc',
                    },
                    take: 50,
                });

                if (sites.length === 0) {
                    break;
                }

                resultado.totalEncontradas += sites.length;

                for (const site of sites) {
                    ultimoId = site.idSite;
                    resultado.procesadas++;

                    try {
                        const coordenadas = await this.googleMapsService.geocodeAddress(
                            site.Calle,
                            site.NoExterior,
                            site.NoInterior,
                            site.Colonia,
                            site.CodigoPostal,
                            site.MunicipioDelegacion,
                            site.Estado,
                            site.Pais || 'México',
                        );

                        if (!coordenadas) {
                            resultado.sinResultados++;
                            this.logger.warn(`No se encontraron coordenadas para Site #${site.idSite}: ${site.Descripcion}`);
                            continue;
                        }

                        // Actualizamos únicamente si todavía falta alguna
                        // coordenada. Esto evita sobrescribir cambios recientes.
                        const actualizacion =
                            await this.prismaService.catSites.updateMany({
                                where: {
                                    idSite: site.idSite,
                                    idEmpresa: companyId,
                                    idTenant,
                                    OR: [
                                        { Latitud: null },
                                        { Longitud: null },
                                    ],
                                },
                                data: {
                                    Latitud: coordenadas.latitud,
                                    Longitud: coordenadas.longitud,
                                },
                            });

                        if (actualizacion.count > 0) {
                            resultado.actualizadas++;

                            this.logger.log(`Coordenadas actualizadas para Site #${site.idSite}: ${coordenadas.latitud}, ${coordenadas.longitud}`);
                        }

                        // Pausa entre llamadas a Google Geocoding.
                        await esperar(150);
                    } catch (error: any) {
                        resultado.errores.push({
                            idSite: site.idSite,
                            descripcion: site.Descripcion || "",
                            error: error.message || 'Error al geolocalizar.',
                        });

                        this.logger.error(`Error geolocalizando Site #${site.idSite}: ${error.message}`);
                    }
                }
            }

            resultado.message =
                `Regularización terminada. ` +
                `${resultado.actualizadas} ubicaciones actualizadas, ` +
                `${resultado.sinResultados} sin resultados y ` +
                `${resultado.errores.length} con errores.`;

            return resultado;

        } catch (error: any) {
            this.logger.error(
                `Error durante la regularización de coordenadas: ${error.message}`,
                error.stack,
            );

            throw new InternalServerErrorException(
                'Ocurrió un error al regularizar las coordenadas de las ubicaciones.',
            );
        }
    }
}