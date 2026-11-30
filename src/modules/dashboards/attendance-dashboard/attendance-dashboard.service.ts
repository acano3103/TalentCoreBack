import {
    BadRequestException,
    Injectable,
    InternalServerErrorException,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { Prisma } from 'generated/prisma/client';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import { AttendanceTrackingConfigService } from 'src/modules/config/attendance-config/attendance-config.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { AttendanceDashboardQueryDto } from './dto/attendance-dashboard-query.dto';
import {
    AttendanceDashboardResponseDto,
    CategoriaAsistenciaJornada,
    EstatusOperativoJornada,
    TipoIncidenciaJornada,
} from './dto/attendance-dashboard-response.dto';

const FECHA_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DIA_MS = 24 * 60 * 60 * 1000;
const MAX_DIAS_PERIODO = 3 * 366;

interface Filtros {
    idTenant: number;
    companyId: number;
    queryDate: string;
    desde: string;
    hasta: string;
    siteFilter?: number[];
    idArea: number | null;
    estatusOperativo: NonNullable<AttendanceDashboardQueryDto['estatusOperativo']>;
}

interface JornadaBiRow {
    idJornada: number;
    idEmpleado: number;
    numeroEmpleado: string | null;
    nombreEmpleado: string;
    puesto: string;
    nombreArea: string;
    servicio: string;
    empleadoActivo: unknown;
    fecha: Date | string;
    horasTrabajadas: unknown;
    minutosRetardo: unknown;
    horasTotalesConExtra: unknown;
    horasExtraTotales: unknown;
    estatusJornada: string;
    revisada: unknown;
    categoriaAsistencia: CategoriaAsistenciaJornada;
    tipoIncidenciaJornada: TipoIncidenciaJornada;
    esEmpleadoActivo: unknown;
    asistenciaRegistrada: unknown;
    enTiempo: unknown;
    conIncidencia: unknown;
    mayor48Hrs: unknown;
    estatusOperativo: EstatusOperativoJornada;
}

interface RegistroAsistenciaBiRow {
    idRegistro: number | bigint;
    idEmpleado: number;
    numeroEmpleado: string | null;
    nombreEmpleado: string;
    puesto: string;
    nombreArea: string;
    servicio: string;
    idJornada: number | null;
    tipoMarcaje: string;
    modalidadRegistro: string;
    canal: string;
    dispositivo: string;
    resultadoGeocerca: string;
    requiereRevision: unknown;
    estatusProcesamiento: string | null;
    fechaHoraRegistro: Date | string;
    fechaHoraRecepcion: Date | string | null;
}

const CANAL_LABELS: Record<string, string> = {
    APP_MOVIL: 'App móvil',
    IVR: 'IVR Telefónico',
    BIOMETRICO: 'Biométrico Artemis',
    NFC: 'NFC Artemis',
    WEB_MANUAL: 'Portal Web RH',
    CLOCK_WEB: 'Reloj web',
    KIOSCO: 'Kiosco',
};

@Injectable()
export class AttendanceDashboardService {
    private readonly logger = new Logger(AttendanceDashboardService.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly attendanceConfig: AttendanceTrackingConfigService,
    ) { }

    async getMetrics(
        user: ActiveUserDto,
        companyId: number,
        queryOrDate?: AttendanceDashboardQueryDto | string,
        idSiteParam?: string,
        idUnidadOperativaParam?: string,
    ): Promise<AttendanceDashboardResponseDto> {
        if (!user.idTenant) {
            throw new InternalServerErrorException('El usuario no tiene un tenant asignado.');
        }

        const empresa = await this.prisma.catEmpresas.findFirst({
            where: { idEmpresa: companyId, OR: [{ idTenant: user.idTenant }, { idTenant: null }] },
            select: { idEmpresa: true },
        });
        if (!empresa) {
            throw new NotFoundException('No se encontró la empresa.');
        }

        const q: AttendanceDashboardQueryDto =
            typeof queryOrDate === 'string'
                ? { date: queryOrDate, idSite: idSiteParam ? Number(idSiteParam) : undefined, idUnidadOperativa: idUnidadOperativaParam ? Number(idUnidadOperativaParam) : undefined }
                : (queryOrDate ?? {});

        const now = new Date();
        const todayStr = now.toISOString().slice(0, 10);
        const queryDate = q.date?.trim() || todayStr;
        if (!FECHA_REGEX.test(queryDate)) {
            throw new BadRequestException('La fecha debe tener el formato YYYY-MM-DD.');
        }

        const { desde, hasta } = this.resolverPeriodo(q.desde, q.hasta, queryDate);
        const isToday = queryDate === todayStr;
        const currentTimeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

        const [y, m, d] = queryDate.split('-').map(Number);
        const diasSemana = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
        const diaSemana = diasSemana[new Date(y, m - 1, d).getDay()];

        const siteFilter = await this.resolverSitios(user.idTenant, q.idSite, q.idUnidadOperativa);

        const f: Filtros = {
            idTenant: user.idTenant,
            companyId,
            queryDate,
            desde,
            hasta,
            siteFilter,
            idArea: q.idArea ?? null,
            estatusOperativo: q.estatusOperativo ?? 'TODOS',
        };

        try {
            const [
                jornadasDia,
                jornadasPeriodo,
                esperadosResult,
                ausentesResult,
                registrosPeriodo,
                saludKioscos,
                opciones,
            ] = await Promise.all([
                this.obtenerJornadas(f, queryDate, queryDate),
                this.obtenerJornadas(f, desde, hasta),
                this.obtenerEsperados(f, diaSemana),
                this.obtenerAusentes(f, diaSemana, isToday, currentTimeStr),
                this.obtenerRegistrosAsistencia(f, desde, hasta),
                this.saludKioscos(user.idTenant, companyId, siteFilter),
                this.obtenerOpciones(user.idTenant),
            ]);

            const totalEsperados = Number(esperadosResult[0]?.totalEsperados ?? 0);
            const ausentesCalculados = Number(ausentesResult[0]?.totalAusentes ?? 0);

            // KPIs a partir de jornadas del día consultado
            let jornadasAbiertas = 0;
            let faltasRegistradas = 0;
            let retardosCount = 0;
            let conIncidenciaCount = 0;
            let mayor48HrsCount = 0;
            let minutosTrabajadosDia = 0;
            let horasExtraDia = 0;

            for (const j of jornadasDia) {
                if (j.estatusJornada === 'ABIERTA') jornadasAbiertas += 1;
                if (j.estatusJornada === 'FALTA') faltasRegistradas += 1;
                const retardo = this.toNumber(j.minutosRetardo) ?? 0;
                if (retardo > 0) retardosCount += 1;
                if ((this.toNumber(j.conIncidencia) ?? 0) === 1) conIncidenciaCount += 1;
                if ((this.toNumber(j.mayor48Hrs) ?? 0) === 1) mayor48HrsCount += 1;
                minutosTrabajadosDia += (this.toNumber(j.horasTrabajadas) ?? 0) * 60;
                horasExtraDia += this.toNumber(j.horasExtraTotales) ?? 0;
            }

            const totalAusentes = Math.max(ausentesCalculados, faltasRegistradas);
            const presentes = jornadasAbiertas;
            const pctAsistencia = totalEsperados > 0 ? Math.round((presentes / totalEsperados) * 100) : 0;
            const pctPlantillaAusente = totalEsperados > 0 ? Math.round((totalAusentes / totalEsperados) * 100) : 0;

            // Excepciones de marcajes en el periodo
            const excepcionesTotal = registrosPeriodo.filter((r) => (this.toNumber(r.requiereRevision) ?? 0) === 1).length;
            const pendientesValidacion = registrosPeriodo.filter(
                (r) =>
                    (this.toNumber(r.requiereRevision) ?? 0) === 1 &&
                    (r.estatusProcesamiento ?? '').toUpperCase() !== 'APROBADO',
            ).length;

            // Estatus operativo y tipos de incidencia sobre jornadas del periodo
            const estatusOp = this.agruparEstatusOperativo(jornadasPeriodo);
            const incidenciasTipo = this.agruparIncidenciasPorTipo(jornadasPeriodo);

            // Distribución por canal y actividad por hora en el periodo
            const totalMarcas = registrosPeriodo.length;
            const mapaCanal = new Map<string, number>();
            const horasMap = new Map<number, { entradas: number; salidas: number }>();
            for (let h = 6; h <= 22; h++) {
                horasMap.set(h, { entradas: 0, salidas: 0 });
            }

            for (const reg of registrosPeriodo) {
                const canalKey = reg.canal || 'NO_ESPECIFICADO';
                mapaCanal.set(canalKey, (mapaCanal.get(canalKey) ?? 0) + 1);

                const fechaHoraStr = this.toIsoString(reg.fechaHoraRegistro);
                const horaNum = Number(fechaHoraStr.slice(11, 13));
                const bucket = horasMap.get(horaNum);
                if (bucket) {
                    const tipoUpper = (reg.tipoMarcaje || '').toUpperCase();
                    if (tipoUpper === 'ENTRADA') bucket.entradas += 1;
                    if (tipoUpper === 'SALIDA') bucket.salidas += 1;
                }
            }

            const distribucionCanales = Array.from(mapaCanal.entries())
                .map(([canal, total]) => ({
                    canal,
                    label: CANAL_LABELS[canal] || canal,
                    total,
                    porcentaje: totalMarcas > 0 ? Math.round((total / totalMarcas) * 100) : 0,
                }))
                .sort((a, b) => b.total - a.total);

            const actividadPorHora = Array.from(horasMap.entries()).map(([h, vals]) => ({
                hora: `${String(h).padStart(2, '0')}:00`,
                entradas: vals.entradas,
                salidas: vals.salidas,
                total: vals.entradas + vals.salidas,
            }));

            const ultimosMovimientos = [...registrosPeriodo]
                .sort((a, b) => this.toIsoString(b.fechaHoraRegistro).localeCompare(this.toIsoString(a.fechaHoraRegistro)))
                .slice(0, 10)
                .map((reg) => ({
                    idRegistro: String(reg.idRegistro),
                    idEmpleado: reg.idEmpleado,
                    nombreCompleto: reg.nombreEmpleado.trim(),
                    numeroEmpleado: reg.numeroEmpleado || null,
                    puesto: reg.puesto,
                    area: reg.nombreArea,
                    tipo: reg.tipoMarcaje,
                    modalidadRegistro: reg.modalidadRegistro,
                    canal: CANAL_LABELS[reg.canal] || reg.canal,
                    dispositivo: reg.dispositivo || null,
                    resultadoGeocerca: reg.resultadoGeocerca,
                    requiereRevision: (this.toNumber(reg.requiereRevision) ?? 0) === 1,
                    estatusProcesamiento: reg.estatusProcesamiento,
                    fechaHora: this.toIsoString(reg.fechaHoraRegistro),
                }));

            const jornadasDetalle = jornadasPeriodo.slice(0, 25).map((j) => ({
                idJornada: j.idJornada,
                idEmpleado: j.idEmpleado,
                numeroEmpleado: j.numeroEmpleado || null,
                nombreEmpleado: j.nombreEmpleado.trim(),
                puesto: j.puesto,
                area: j.nombreArea,
                fecha: this.toDateString(j.fecha),
                horasTrabajadas: this.redondear(this.toNumber(j.horasTrabajadas) ?? 0, 2),
                horasExtraTotales: this.redondear(this.toNumber(j.horasExtraTotales) ?? 0, 2),
                minutosRetardo: this.toNumber(j.minutosRetardo) ?? 0,
                estatusJornada: j.estatusJornada,
                categoriaAsistencia: j.categoriaAsistencia,
                tipoIncidenciaJornada: j.tipoIncidenciaJornada,
                estatusOperativo: j.estatusOperativo,
                mayor48Hrs: (this.toNumber(j.mayor48Hrs) ?? 0) === 1,
                revisada: (this.toNumber(j.revisada) ?? 0) === 1,
            }));

            return {
                fechaConsulta: queryDate,
                periodo: { desde, hasta },
                resumenKpis: {
                    presentes: {
                        total: presentes,
                        esperados: totalEsperados,
                        porcentajeAsistencia: pctAsistencia,
                    },
                    ausentes: {
                        total: totalAusentes,
                        porcentajePlantilla: pctPlantillaAusente,
                    },
                    retardos: {
                        total: retardosCount,
                    },
                    jornadasAbiertas: {
                        total: jornadasAbiertas,
                    },
                    conIncidencia: {
                        total: conIncidenciaCount,
                    },
                    mayor48Hrs: {
                        total: mayor48HrsCount,
                    },
                    horasTrabajadasTotal: this.redondear(minutosTrabajadosDia / 60, 2),
                    horasExtraTotal: this.redondear(horasExtraDia, 2),
                    excepciones: {
                        total: excepcionesTotal,
                        pendientesValidacion,
                    },
                },
                estatusOperativo: estatusOp,
                incidenciasPorTipo: incidenciasTipo,
                distribucionCanales,
                actividadPorHora,
                ultimosMovimientos,
                jornadasDetalle,
                saludCanales: {
                    kioscos: saludKioscos,
                },
                opciones,
            };
        } catch (error) {
            if (error instanceof BadRequestException || error instanceof NotFoundException) {
                throw error;
            }
            this.logger.error(`Error procesando métricas del dashboard de asistencia para empresa ${companyId}`, error);
            throw new InternalServerErrorException('No se pudieron calcular las métricas del dashboard de asistencia.');
        }
    }

    private async obtenerJornadas(f: Filtros, desde: string, hasta: string): Promise<JornadaBiRow[]> {
        const condSite = f.siteFilter?.length ? Prisma.sql`AND e.idSite IN (${Prisma.join(f.siteFilter)})` : Prisma.empty;
        const condArea = f.idArea ? Prisma.sql`AND p.idArea = ${f.idArea}` : Prisma.empty;
        const condEstatus = this.buildCondicionEstatusOperativo(f.estatusOperativo);

        return this.prisma.$queryRaw<JornadaBiRow[]>(Prisma.sql`
      SELECT
        je.idJornada,
        je.idEmpleado,
        e.numeroEmpleado,
        CONCAT(e.nombre, ' ', e.primerApellido, ' ', COALESCE(e.segundoApellido, '')) AS nombreEmpleado,
        COALESCE(p.NombrePuesto, 'Sin Puesto') AS puesto,
        COALESCE(a.Descripcion, 'Sin Área') AS nombreArea,
        COALESCE(CAST(e.idCampania AS CHAR), 'Sin Servicio') AS servicio,
        e.activo AS empleadoActivo,
        je.fecha,
        ROUND(je.minutosTrabajados / 60.0, 2) AS horasTrabajadas,
        je.minutosRetardo,
        ROUND((COALESCE(je.minutosTrabajados, 0) + COALESCE(je.minutosExtraDobles, 0) + COALESCE(je.minutosExtraTriples, 0)) / 60.0, 2) AS horasTotalesConExtra,
        ROUND((COALESCE(je.minutosExtraDobles, 0) + COALESCE(je.minutosExtraTriples, 0)) / 60.0, 2) AS horasExtraTotales,
        je.estatusJornada,
        je.revisada,
        CASE
          WHEN je.estatusJornada = 'CERRADA' AND COALESCE(je.minutosRetardo, 0) = 0 THEN 'En tiempo'
          WHEN je.estatusJornada = 'CERRADA' AND COALESCE(je.minutosRetardo, 0) > 0 THEN 'Con incidencia'
          WHEN je.estatusJornada IN ('ABIERTA', 'INCOMPLETA', 'CIERRE_AUTOMATICO') THEN 'Con incidencia'
          ELSE 'Fuera de servicio'
        END AS categoriaAsistencia,
        CASE
          WHEN COALESCE(je.minutosRetardo, 0) > 0 THEN 'Retardo'
          WHEN je.estatusJornada = 'CIERRE_AUTOMATICO' THEN 'Cierre automático / Sin marca'
          WHEN je.estatusJornada IN ('ABIERTA', 'INCOMPLETA') THEN 'Jornada incompleta'
          ELSE 'Sin incidencia'
        END AS tipoIncidenciaJornada,
        CASE WHEN e.activo = 1 THEN 1 ELSE 0 END AS esEmpleadoActivo,
        CASE WHEN je.horaEntradaReal IS NOT NULL OR je.estatusJornada = 'CERRADA' THEN 1 ELSE 0 END AS asistenciaRegistrada,
        CASE WHEN je.estatusJornada = 'CERRADA' AND COALESCE(je.minutosRetardo, 0) = 0 THEN 1 ELSE 0 END AS enTiempo,
        CASE
          WHEN COALESCE(je.minutosRetardo, 0) > 0
            OR je.estatusJornada IN ('ABIERTA', 'INCOMPLETA', 'CIERRE_AUTOMATICO') THEN 1
          ELSE 0
        END AS conIncidencia,
        CASE
          WHEN ((COALESCE(je.minutosTrabajados, 0) + COALESCE(je.minutosExtraDobles, 0) + COALESCE(je.minutosExtraTriples, 0)) / 60.0) > 48 THEN 1
          ELSE 0
        END AS mayor48Hrs,
        CASE
          WHEN e.activo = 0 THEN 'Fuera de servicio'
          WHEN EXISTS (
            SELECT 1
            FROM SolicitudesIncidencias si
            INNER JOIN CatTipoMovimiento ctm ON si.idTipoMovimiento = ctm.idTipoMovimiento
            WHERE si.idEmpleado = je.idEmpleado
              AND si.estatus = 'APROBADA'
              AND je.fecha BETWEEN si.fechaInicio AND si.fechaFin
              AND ctm.codigo = 'VACACIONES'
          ) THEN 'Vacaciones'
          WHEN EXISTS (
            SELECT 1
            FROM SolicitudesIncidencias si
            INNER JOIN CatTipoMovimiento ctm ON si.idTipoMovimiento = ctm.idTipoMovimiento
            WHERE si.idEmpleado = je.idEmpleado
              AND si.estatus = 'APROBADA'
              AND je.fecha BETWEEN si.fechaInicio AND si.fechaFin
              AND ctm.codigo = 'INCAPACIDAD_MEDICA'
          ) THEN 'Incapacidad'
          WHEN je.estatusJornada = 'CERRADA' OR je.horaEntradaReal IS NOT NULL THEN 'En servicio'
          ELSE 'Fuera de servicio'
        END AS estatusOperativo
      FROM JornadasEmpleado je
      INNER JOIN Empleados e ON je.idEmpleado = e.idEmpleado
      INNER JOIN CatEmpresas ce ON je.idEmpresa = ce.idEmpresa
      LEFT JOIN CatPuestos p ON e.idPuesto = p.idPuesto
      LEFT JOIN CatAreas a ON p.idArea = a.idArea
      WHERE je.idEmpresa = ${f.companyId}
        AND (je.idTenant = ${f.idTenant} OR je.idTenant IS NULL)
        AND DATE(je.fecha) BETWEEN ${desde} AND ${hasta}
        ${condSite}
        ${condArea}
        ${condEstatus}
      ORDER BY je.fecha DESC, je.idJornada DESC
    `);
    }

    private async obtenerRegistrosAsistencia(
        f: Filtros,
        desde: string,
        hasta: string,
    ): Promise<RegistroAsistenciaBiRow[]> {
        const condSite = f.siteFilter?.length ? Prisma.sql`AND e.idSite IN (${Prisma.join(f.siteFilter)})` : Prisma.empty;
        const condArea = f.idArea ? Prisma.sql`AND p.idArea = ${f.idArea}` : Prisma.empty;
        const inicio = `${desde} 00:00:00`;
        const fin = `${hasta} 23:59:59`;

        return this.prisma.$queryRaw<RegistroAsistenciaBiRow[]>(Prisma.sql`
      SELECT
        ra.idRegistro,
        ra.idEmpleado,
        e.numeroEmpleado,
        CONCAT(e.nombre, ' ', e.primerApellido, ' ', COALESCE(e.segundoApellido, '')) AS nombreEmpleado,
        COALESCE(p.NombrePuesto, 'Sin Puesto') AS puesto,
        COALESCE(a.Descripcion, 'Sin Área') AS nombreArea,
        COALESCE(CAST(e.idCampania AS CHAR), 'Sin Servicio') AS servicio,
        ra.idJornada,
        ra.tipo AS tipoMarcaje,
        COALESCE(ra.metodoIdentificacion, 'NO_ESPECIFICADO') AS modalidadRegistro,
        COALESCE(ra.canal, 'NO_ESPECIFICADO') AS canal,
        COALESCE(ra.nombreDispositivo, 'Sin Dispositivo') AS dispositivo,
        COALESCE(ra.resultadoGeocerca, 'NO_APLICA') AS resultadoGeocerca,
        ra.requiereRevision,
        ra.estatusProcesamiento,
        ra.fechaHoraRegistro,
        ra.fechaHoraRecepcion
      FROM RegistrosAsistencia ra
      INNER JOIN Empleados e ON ra.idEmpleado = e.idEmpleado
      INNER JOIN CatEmpresas ce ON ra.idEmpresa = ce.idEmpresa
      LEFT JOIN CatPuestos p ON e.idPuesto = p.idPuesto
      LEFT JOIN CatAreas a ON p.idArea = a.idArea
      WHERE ra.idEmpresa = ${f.companyId}
        AND (ra.idTenant = ${f.idTenant} OR ra.idTenant IS NULL)
        AND ra.fechaHoraRegistro BETWEEN ${inicio} AND ${fin}
        ${condSite}
        ${condArea}
      ORDER BY ra.fechaHoraRegistro DESC
    `);
    }

    private async obtenerEsperados(f: Filtros, diaSemana: string) {
        const condSite = f.siteFilter?.length ? Prisma.sql`AND ep.idSite IN (${Prisma.join(f.siteFilter)})` : Prisma.empty;
        const condArea = f.idArea ? Prisma.sql`AND p.idArea = ${f.idArea}` : Prisma.empty;

        return this.prisma.$queryRaw<Array<{ totalEsperados: bigint }>>(Prisma.sql`
      SELECT COUNT(DISTINCT h.idEmpleado) AS totalEsperados
      FROM HorariosEmpleado h
      INNER JOIN Empleados ep ON ep.idEmpleado = h.idEmpleado
      LEFT JOIN CatPuestos p ON ep.idPuesto = p.idPuesto
      WHERE ep.idEmpresa = ${f.companyId}
        AND (ep.idTenant = ${f.idTenant} OR ep.idTenant IS NULL)
        AND ep.activo = 1
        AND h.DiaSemana = ${diaSemana}
        AND h.HoraEntrada IS NOT NULL
        AND (
          h.Modalidad IS NULL
          OR (
            LOWER(h.Modalidad) NOT LIKE '%remoto%'
            AND LOWER(h.Modalidad) NOT LIKE '%home%'
          )
        )
        ${condSite}
        ${condArea}
    `);
    }

    private async obtenerAusentes(f: Filtros, diaSemana: string, isToday: boolean, currentTimeStr: string) {
        const condSite = f.siteFilter?.length ? Prisma.sql`AND ep.idSite IN (${Prisma.join(f.siteFilter)})` : Prisma.empty;
        const condArea = f.idArea ? Prisma.sql`AND p.idArea = ${f.idArea}` : Prisma.empty;

        return this.prisma.$queryRaw<Array<{ totalAusentes: bigint }>>(Prisma.sql`
      SELECT COUNT(DISTINCT h.idEmpleado) AS totalAusentes
      FROM HorariosEmpleado h
      INNER JOIN Empleados ep ON ep.idEmpleado = h.idEmpleado
      LEFT JOIN CatPuestos p ON ep.idPuesto = p.idPuesto
      WHERE ep.idEmpresa = ${f.companyId}
        AND (ep.idTenant = ${f.idTenant} OR ep.idTenant IS NULL)
        AND ep.activo = 1
        AND h.DiaSemana = ${diaSemana}
        AND h.HoraEntrada IS NOT NULL
        AND (
          h.Modalidad IS NULL
          OR (
            LOWER(h.Modalidad) NOT LIKE '%remoto%'
            AND LOWER(h.Modalidad) NOT LIKE '%home%'
          )
        )
        ${isToday ? Prisma.sql`AND h.HoraEntrada <= ${currentTimeStr}` : Prisma.empty}
        AND h.idEmpleado NOT IN (
          SELECT j.idEmpleado
          FROM JornadasEmpleado j
          WHERE j.idEmpresa = ${f.companyId}
            AND (j.idTenant = ${f.idTenant} OR j.idTenant IS NULL)
            AND DATE(j.fecha) = ${f.queryDate}
            AND j.estatusJornada IN ('ABIERTA', 'CERRADA', 'CIERRE_AUTOMATICO')
        )
        ${condSite}
        ${condArea}
    `);
    }

    private buildCondicionEstatusOperativo(estatus: Filtros['estatusOperativo']) {
        switch (estatus) {
            case 'EN_SERVICIO':
                return Prisma.sql`AND e.activo = 1 AND (je.estatusJornada = 'CERRADA' OR je.horaEntradaReal IS NOT NULL)`;
            case 'CON_INCIDENCIA':
                return Prisma.sql`AND (COALESCE(je.minutosRetardo, 0) > 0 OR je.estatusJornada IN ('ABIERTA', 'INCOMPLETA', 'CIERRE_AUTOMATICO'))`;
            case 'VACACIONES':
                return Prisma.sql`AND EXISTS (
          SELECT 1 FROM SolicitudesIncidencias si
          INNER JOIN CatTipoMovimiento ctm ON si.idTipoMovimiento = ctm.idTipoMovimiento
          WHERE si.idEmpleado = je.idEmpleado AND si.estatus = 'APROBADA'
            AND je.fecha BETWEEN si.fechaInicio AND si.fechaFin AND ctm.codigo = 'VACACIONES'
        )`;
            case 'INCAPACIDAD':
                return Prisma.sql`AND EXISTS (
          SELECT 1 FROM SolicitudesIncidencias si
          INNER JOIN CatTipoMovimiento ctm ON si.idTipoMovimiento = ctm.idTipoMovimiento
          WHERE si.idEmpleado = je.idEmpleado AND si.estatus = 'APROBADA'
            AND je.fecha BETWEEN si.fechaInicio AND si.fechaFin AND ctm.codigo = 'INCAPACIDAD_MEDICA'
        )`;
            case 'FUERA_DE_SERVICIO':
                return Prisma.sql`AND (e.activo = 0 OR (je.estatusJornada <> 'CERRADA' AND je.horaEntradaReal IS NULL))`;
            default:
                return Prisma.empty;
        }
    }

    private agruparEstatusOperativo(jornadas: JornadaBiRow[]) {
        const orden: EstatusOperativoJornada[] = [
            'En servicio',
            'Vacaciones',
            'Incapacidad',
            'Fuera de servicio',
        ];
        const mapa = new Map<EstatusOperativoJornada, number>();
        for (const j of jornadas) {
            const est = j.estatusOperativo || 'Fuera de servicio';
            mapa.set(est, (mapa.get(est) ?? 0) + 1);
        }
        return orden.map((estatus) => ({ estatus, total: mapa.get(estatus) ?? 0 }));
    }

    private agruparIncidenciasPorTipo(jornadas: JornadaBiRow[]) {
        const orden: TipoIncidenciaJornada[] = [
            'Retardo',
            'Cierre automático / Sin marca',
            'Jornada incompleta',
            'Sin incidencia',
        ];
        const mapa = new Map<TipoIncidenciaJornada, number>();
        for (const j of jornadas) {
            const tipo = j.tipoIncidenciaJornada || 'Sin incidencia';
            mapa.set(tipo, (mapa.get(tipo) ?? 0) + 1);
        }
        return orden
            .map((tipo) => ({ tipo, total: mapa.get(tipo) ?? 0 }))
            .filter((x) => x.total > 0);
    }

    private async resolverSitios(
        idTenant: number,
        idSite?: number,
        idUnidadOperativa?: number,
    ): Promise<number[] | undefined> {
        if (idSite) return [idSite];
        if (idUnidadOperativa) {
            const sites = await this.prisma.catSites.findMany({
                where: { idUnidadOperativa, OR: [{ idTenant }] },
                select: { idSite: true },
            });
            return sites.map((s) => s.idSite);
        }
        return undefined;
    }

    private async obtenerOpciones(idTenant: number) {
        const [areas, ubicaciones] = await Promise.all([
            this.prisma.catAreas.findMany({
                where: { Activo: true, OR: [{ idTenant }, { idTenant: null }] },
                select: { idArea: true, Descripcion: true },
                orderBy: { Descripcion: 'asc' },
            }),
            this.prisma.catSites.findMany({
                where: { Activo: true, OR: [{ idTenant }] },
                select: { idSite: true, Descripcion: true },
                orderBy: { Descripcion: 'asc' },
            }),
        ]);

        return {
            areas: areas.map((a) => ({ idArea: a.idArea, nombre: a.Descripcion ?? 'Sin Área' })),
            ubicaciones: ubicaciones.map((u) => ({ idSite: u.idSite, nombre: u.Descripcion ?? 'Sin Ubicación' })),
        };
    }

    private async saludKioscos(
        idTenant: number,
        companyId: number,
        siteFilter?: number[],
    ): Promise<{ total: number; enLinea: number; sinConexion: number }> {
        const config = await this.attendanceConfig.getConfiguracionAsistencia(idTenant, companyId);
        const minutos = config.kiosco.minutosSinLatidoParaOffline;
        const umbral = new Date(Date.now() - minutos * 60_000);
        const empresa = {
            idTenant,
            idEmpresa: companyId,
            ...(siteFilter ? { KioscoSites: { some: { idSite: { in: siteFilter } } } } : {}),
        };

        const [total, enLinea, sinConexion] = await Promise.all([
            this.prisma.kioscosAsistencia.count({ where: empresa }),
            this.prisma.kioscosAsistencia.count({
                where: { ...empresa, estatus: { not: 'BAJA' }, ultimoLatido: { gte: umbral } },
            }),
            this.prisma.kioscosAsistencia.count({
                where: { ...empresa, estatus: { not: 'BAJA' }, ultimoLatido: { lt: umbral } },
            }),
        ]);

        return { total, enLinea, sinConexion };
    }

    private resolverPeriodo(
        desde?: string,
        hasta?: string,
        fallbackFecha?: string,
    ): { desde: string; hasta: string } {
        const base = fallbackFecha || new Date().toISOString().slice(0, 10);
        const d = desde?.trim() || base;
        const h = hasta?.trim() || base;

        if (!FECHA_REGEX.test(d) || !FECHA_REGEX.test(h)) {
            throw new BadRequestException('Las fechas deben tener el formato YYYY-MM-DD.');
        }
        if (d > h) {
            throw new BadRequestException('La fecha inicial no puede ser posterior a la final.');
        }
        const diffDias = (new Date(`${h}T00:00:00Z`).getTime() - new Date(`${d}T00:00:00Z`).getTime()) / DIA_MS;
        if (diffDias > MAX_DIAS_PERIODO) {
            throw new BadRequestException('El periodo no puede exceder los 3 años.');
        }
        return { desde: d, hasta: h };
    }

    private toDateString(val: Date | string): string {
        if (val instanceof Date) return val.toISOString().slice(0, 10);
        return String(val).slice(0, 10);
    }

    private toIsoString(val: Date | string): string {
        if (val instanceof Date) return val.toISOString();
        return String(val);
    }

    private toNumber(val: unknown): number | null {
        if (val === null || val === undefined) return null;
        if (typeof val === 'bigint') return Number(val);
        const n = Number(val);
        return Number.isFinite(n) ? n : null;
    }

    private redondear(n: number, decimales: number): number {
        const factor = 10 ** decimales;
        return Math.round(n * factor) / factor;
    }
}