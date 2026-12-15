import { Prisma } from 'generated/prisma/client';

export interface PrenominaQueryParams {
    dateFrom: string; // 'YYYY-MM-DD'
    dateTo: string;   // 'YYYY-MM-DD'
}

const DAY_NAMES_ES = ['Dom', 'Lun', 'Mar', 'Mie', 'Jue', 'Vie', 'Sab'];

function isValidIsoDate(dateStr: string): boolean {
    return /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

function getIsoWeekNumber(dateUtc: Date): string {
    const utc = new Date(Date.UTC(dateUtc.getUTCFullYear(), dateUtc.getUTCMonth(), dateUtc.getUTCDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    return String(weekNo).padStart(2, '0');
}

export function buildPrenominaDateRange(dateFrom: string, dateTo: string): {
    dateStr: string;
    columnLabel: string;
}[] {
    if (!isValidIsoDate(dateFrom) || !isValidIsoDate(dateTo)) {
        throw new Error('Las fechas deben tener el formato YYYY-MM-DD.');
    }

    const items: { dateStr: string; columnLabel: string }[] = [];
    const start = new Date(`${dateFrom}T00:00:00Z`);
    const end = new Date(`${dateTo}T00:00:00Z`);

    for (let cur = new Date(start); cur <= end; cur.setUTCDate(cur.getUTCDate() + 1)) {
        const yyyy = cur.getUTCFullYear();
        const mm = String(cur.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(cur.getUTCDate()).padStart(2, '0');
        const dateStr = `${yyyy}-${mm}-${dd}`;
        const sem = getIsoWeekNumber(cur);
        const dia = DAY_NAMES_ES[cur.getUTCDay()];
        items.push({
            dateStr,
            columnLabel: `Sem ${sem} | ${dia} ${dateStr}`,
        });
    }

    return items;
}

export function buildMademaPrenominaSql({ dateFrom, dateTo }: PrenominaQueryParams): Prisma.Sql {
    const days = buildPrenominaDateRange(dateFrom, dateTo);

    const effectiveMinutesExpr = `
    CASE
      WHEN j.estatusJornada = 'CERRADA'
        THEN COALESCE(j.minutosTrabajados, 0)
      WHEN j.estatusJornada = 'CIERRE_AUTOMATICO' THEN
        CASE
          WHEN j.horaSalidaTeorica >= j.horaEntradaTeorica
            THEN TIME_TO_SEC(TIMEDIFF(j.horaSalidaTeorica, j.horaEntradaTeorica)) / 60
          ELSE (86400 - TIME_TO_SEC(j.horaEntradaTeorica)
                + TIME_TO_SEC(j.horaSalidaTeorica)) / 60
        END
      ELSE 0
    END
  `;

    const dayColumnsSql =
        days.length > 0
            ? days
                .map(
                    (d) =>
                        `COALESCE(MAX(CASE WHEN jd.fecha = '${d.dateStr}' THEN jd.valor END), '0') AS \`${d.columnLabel}\``,
                )
                .join(', ')
            : `'0' AS \`Sin_Dias\``;

    const calendarUnionSql =
        days.length > 0
            ? days.map((d) => `SELECT '${d.dateStr}' AS fecha`).join(' UNION ALL ')
            : `SELECT NULL AS fecha WHERE 1 = 0`;

    const sqlText = `
    SELECT
      MAX(e.telefonoMovil) AS \`Número telefónico\`,
      MAX(cc.Codigo) AS \`Ce.Co.\`,
      MAX(hs.salarioBruto) AS \`Salario\`,
      MAX(e.numeroEmpleado) AS \`Clave_Trabajador\`,
      MAX(TRIM(CONCAT(
        COALESCE(e.nombre, ''), ' ',
        COALESCE(e.primerApellido, ''), ' ',
        COALESCE(e.segundoApellido, '')
      ))) AS \`Nombre trabajador\`,
      MAX(CASE WHEN TIME(he.HoraEntrada) < '14:00:00'
        THEN 'MAT' ELSE 'VESP' END) AS \`Turno\`,
      MAX(crp.RegistroPatronal) AS \`Registro Patronal\`,
      MAX(ce.razon_social) AS \`Razón social\`,
      MAX(cs.Descripcion) AS \`Servicio\`,
      MAX(cp.NombrePuesto) AS \`Puesto\`,
      ${dayColumnsSql},
      MAX(CASE WHEN e.activo = 1 THEN 'ACTIVO' ELSE 'BAJA' END) AS \`STATUS\`,
      MAX(mi.fechaEfectiva) AS \`FECHA BAJA\`,
      MAX(ra.ultimoDiaLaborado) AS \`ULTIMO DIA LABORADO\`,
      MAX(e.fechaIngreso) AS \`FECHA INGRESO\`,
      '0' AS \`FJ\`,
      '0' AS \`FJINJ\`,
      MAX(COALESCE(inc_tot.totalPermisos, 0)) AS \`PERM\`,
      MAX(COALESCE(inc_tot.totalIncapacidades, 0)) AS \`INC\`,
      '0' AS \`T. EXT\`,
      MAX(COALESCE(inc_tot.totalVacaciones, 0)) AS \`Vac\`,
      MAX(COALESCE(tot.totalAsistencia, 0)) AS \`ASIS\`,
      MAX(COALESCE(tot.totalAsistencia, 0)) AS \`TOTAL ASISTENCIA\`,
      MAX(COALESCE(tot.totalRetardos, 0)) AS \`Retardos\`
    FROM Empleados e
    LEFT JOIN CatEmpresas ce ON e.idEmpresa = ce.idEmpresa
    LEFT JOIN CatPuestos cp ON e.idPuesto = cp.idPuesto
    LEFT JOIN CatSites cs ON e.idSite = cs.idSite
    LEFT JOIN CatRegistrosPatronales crp ON cs.idRegistroPatronal = crp.idRegistroPatronal
    LEFT JOIN RelAreasUbicaciones rau ON rau.idSite = cs.idSite AND rau.idArea = cp.idArea
    LEFT JOIN CatCentroCostos cc ON rau.idCentroCostos = cc.idCentroCostos
    LEFT JOIN HistorialSalarios hs ON e.idEmpleado = hs.idEmpleado
    LEFT JOIN (
      SELECT idEmpleado, HoraEntrada
      FROM HorariosEmpleado
      WHERE DiaSemana = 'Lunes'
    ) he ON e.idEmpleado = he.idEmpleado
    LEFT JOIN (
      SELECT idEmpleado, fechaEfectiva
      FROM MovimientosInternos
      WHERE idTipoMovimiento = 13
        AND estatus = 'APROBADA'
    ) mi ON e.idEmpleado = mi.idEmpleado
    LEFT JOIN (
      SELECT idEmpleado, DATE(MAX(fechaHoraRegistro)) AS ultimoDiaLaborado
      FROM RegistrosAsistencia
      GROUP BY idEmpleado
    ) ra ON e.idEmpleado = ra.idEmpleado
    LEFT JOIN (
      SELECT
        z.idEmpleado,
        z.fecha,
        MAX(z.valor) AS valor
      FROM (
        SELECT
          j.idEmpleado,
          j.fecha,
          CASE
            WHEN ctm.codigo = 'VACACIONES' THEN 'V'
            WHEN ctm.codigo = 'INCAPACIDAD_MEDICA' THEN 'INC'
            WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE') THEN 'P'
            WHEN j.estatusJornada = 'FALTA' THEN '0'
            WHEN j.estatusJornada = 'ABIERTA' THEN 'VAL'
            WHEN j.estatusJornada IN ('CERRADA', 'CIERRE_AUTOMATICO') THEN
              CASE
                WHEN (${effectiveMinutesExpr}) >= 900 THEN '2'
                WHEN (${effectiveMinutesExpr}) >= 540 THEN '1.5'
                WHEN (${effectiveMinutesExpr}) >= 420 THEN '1'
                WHEN (${effectiveMinutesExpr}) >= 210 THEN '.50'
                WHEN (${effectiveMinutesExpr}) >= 90 THEN '.25'
                ELSE '0'
              END
            WHEN j.fecha IS NOT NULL THEN '0'
            ELSE '0'
          END AS valor
        FROM JornadasEmpleado j
        LEFT JOIN SolicitudesIncidencias si
          ON si.idEmpleado = j.idEmpleado
          AND j.fecha BETWEEN si.fechaInicio AND si.fechaFin
        LEFT JOIN CatTipoMovimiento ctm
          ON si.idTipoMovimiento = ctm.idTipoMovimiento
        WHERE j.fecha BETWEEN ? AND ?

        UNION ALL

        SELECT
          si.idEmpleado,
          cal.fecha,
          CASE
            WHEN ctm.codigo = 'VACACIONES' THEN 'V'
            WHEN ctm.codigo = 'INCAPACIDAD_MEDICA' THEN 'INC'
            WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE') THEN 'P'
            ELSE '0'
          END AS valor
        FROM SolicitudesIncidencias si
        INNER JOIN CatTipoMovimiento ctm
          ON si.idTipoMovimiento = ctm.idTipoMovimiento
        INNER JOIN (${calendarUnionSql}) cal
          ON cal.fecha BETWEEN si.fechaInicio AND si.fechaFin
        WHERE si.fechaInicio <= ?
          AND si.fechaFin >= ?
          AND ctm.codigo IN (
            'VACACIONES',
            'INCAPACIDAD_MEDICA',
            'PERMISO_CON_GOCE',
            'PERMISO_SIN_GOCE'
          )
      ) z
      GROUP BY z.idEmpleado, z.fecha
    ) jd ON e.idEmpleado = jd.idEmpleado
    LEFT JOIN (
      SELECT
        idEmpleado,
        SUM(CASE
          WHEN estatusJornada IN ('CERRADA', 'CIERRE_AUTOMATICO') THEN
            CASE
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 900 THEN 2.00
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 540 THEN 1.50
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 420 THEN 1.00
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 210 THEN 0.50
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 90 THEN 0.25
              ELSE 0
            END
          ELSE 0
        END) AS totalAsistencia,
        SUM(CASE WHEN COALESCE(minutosRetardo, 0) > 0
          THEN 1 ELSE 0 END) AS totalRetardos
      FROM JornadasEmpleado
      WHERE fecha BETWEEN ? AND ?
      GROUP BY idEmpleado
    ) tot ON e.idEmpleado = tot.idEmpleado
    LEFT JOIN (
      SELECT
        si.idEmpleado,
        SUM(CASE WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE')
          THEN DATEDIFF(LEAST(si.fechaFin, ?), GREATEST(si.fechaInicio, ?)) + 1 ELSE 0 END) AS totalPermisos,
        SUM(CASE WHEN ctm.codigo = 'INCAPACIDAD_MEDICA'
          THEN DATEDIFF(LEAST(si.fechaFin, ?), GREATEST(si.fechaInicio, ?)) + 1 ELSE 0 END) AS totalIncapacidades,
        SUM(CASE WHEN ctm.codigo = 'VACACIONES'
          THEN DATEDIFF(LEAST(si.fechaFin, ?), GREATEST(si.fechaInicio, ?)) + 1 ELSE 0 END) AS totalVacaciones
      FROM SolicitudesIncidencias si
      JOIN CatTipoMovimiento ctm
        ON si.idTipoMovimiento = ctm.idTipoMovimiento
      WHERE si.fechaInicio <= ?
        AND si.fechaFin >= ?
        AND GREATEST(si.fechaInicio, ?) <= LEAST(si.fechaFin, ?)
      GROUP BY si.idEmpleado
    ) inc_tot ON e.idEmpleado = inc_tot.idEmpleado
    GROUP BY e.idEmpleado
  `;

    // Los 13 placeholders '?' corresponden exactamente a las fechas en orden
    return Prisma.raw(sqlText) as unknown as Prisma.Sql;
}

export function executeMademaPrenominaQuery(
    prisma: { $queryRaw: <T = any>(query: Prisma.Sql) => Promise<T> },
    params: PrenominaQueryParams,
): Promise<Record<string, any>[]> {
    const { dateFrom, dateTo } = params;
    const days = buildPrenominaDateRange(dateFrom, dateTo);

    const effectiveMinutesExpr = `
    CASE
      WHEN j.estatusJornada = 'CERRADA'
        THEN COALESCE(j.minutosTrabajados, 0)
      WHEN j.estatusJornada = 'CIERRE_AUTOMATICO' THEN
        CASE
          WHEN j.horaSalidaTeorica >= j.horaEntradaTeorica
            THEN TIME_TO_SEC(TIMEDIFF(j.horaSalidaTeorica, j.horaEntradaTeorica)) / 60
          ELSE (86400 - TIME_TO_SEC(j.horaEntradaTeorica)
                + TIME_TO_SEC(j.horaSalidaTeorica)) / 60
        END
      ELSE 0
    END
  `;

    const dayColumnsSql =
        days.length > 0
            ? days
                .map(
                    (d) =>
                        `COALESCE(MAX(CASE WHEN jd.fecha = '${d.dateStr}' THEN jd.valor END), '0') AS \`${d.columnLabel}\``,
                )
                .join(', ')
            : `'0' AS \`Sin_Dias\``;

    const calendarUnionSql =
        days.length > 0
            ? days.map((d) => `SELECT '${d.dateStr}' AS fecha`).join(' UNION ALL ')
            : `SELECT NULL AS fecha WHERE 1 = 0`;

    const query = Prisma.sql`
    SELECT
      MAX(e.telefonoMovil) AS \`Número telefónico\`,
      MAX(cc.Codigo) AS \`Ce.Co.\`,
      MAX(hs.salarioBruto) AS \`Salario\`,
      MAX(e.numeroEmpleado) AS \`Clave_Trabajador\`,
      MAX(TRIM(CONCAT(
        COALESCE(e.nombre, ''), ' ',
        COALESCE(e.primerApellido, ''), ' ',
        COALESCE(e.segundoApellido, '')
      ))) AS \`Nombre trabajador\`,
      MAX(CASE WHEN TIME(he.HoraEntrada) < '14:00:00'
        THEN 'MAT' ELSE 'VESP' END) AS \`Turno\`,
      MAX(crp.RegistroPatronal) AS \`Registro Patronal\`,
      MAX(ce.razon_social) AS \`Razón social\`,
      MAX(cs.Descripcion) AS \`Servicio\`,
      MAX(cp.NombrePuesto) AS \`Puesto\`,
      ${Prisma.raw(dayColumnsSql)},
      MAX(CASE WHEN e.activo = 1 THEN 'ACTIVO' ELSE 'BAJA' END) AS \`STATUS\`,
      MAX(mi.fechaEfectiva) AS \`FECHA BAJA\`,
      MAX(ra.ultimoDiaLaborado) AS \`ULTIMO DIA LABORADO\`,
      MAX(e.fechaIngreso) AS \`FECHA INGRESO\`,
      '0' AS \`FJ\`,
      '0' AS \`FJINJ\`,
      MAX(COALESCE(inc_tot.totalPermisos, 0)) AS \`PERM\`,
      MAX(COALESCE(inc_tot.totalIncapacidades, 0)) AS \`INC\`,
      '0' AS \`T. EXT\`,
      MAX(COALESCE(inc_tot.totalVacaciones, 0)) AS \`Vac\`,
      MAX(COALESCE(tot.totalAsistencia, 0)) AS \`ASIS\`,
      MAX(COALESCE(tot.totalAsistencia, 0)) AS \`TOTAL ASISTENCIA\`,
      MAX(COALESCE(tot.totalRetardos, 0)) AS \`Retardos\`
    FROM Empleados e
    LEFT JOIN CatEmpresas ce ON e.idEmpresa = ce.idEmpresa
    LEFT JOIN CatPuestos cp ON e.idPuesto = cp.idPuesto
    LEFT JOIN CatSites cs ON e.idSite = cs.idSite
    LEFT JOIN CatRegistrosPatronales crp ON cs.idRegistroPatronal = crp.idRegistroPatronal
    LEFT JOIN RelAreasUbicaciones rau ON rau.idSite = cs.idSite AND rau.idArea = cp.idArea
    LEFT JOIN CatCentroCostos cc ON rau.idCentroCostos = cc.idCentroCostos
    LEFT JOIN HistorialSalarios hs ON e.idEmpleado = hs.idEmpleado
    LEFT JOIN (
      SELECT idEmpleado, HoraEntrada
      FROM HorariosEmpleado
      WHERE DiaSemana = 'Lunes'
    ) he ON e.idEmpleado = he.idEmpleado
    LEFT JOIN (
      SELECT idEmpleado, fechaEfectiva
      FROM MovimientosInternos
      WHERE idTipoMovimiento = 13
        AND estatus = 'APROBADA'
    ) mi ON e.idEmpleado = mi.idEmpleado
    LEFT JOIN (
      SELECT idEmpleado, DATE(MAX(fechaHoraRegistro)) AS ultimoDiaLaborado
      FROM RegistrosAsistencia
      GROUP BY idEmpleado
    ) ra ON e.idEmpleado = ra.idEmpleado
    LEFT JOIN (
      SELECT
        z.idEmpleado,
        z.fecha,
        MAX(z.valor) AS valor
      FROM (
        SELECT
          j.idEmpleado,
          j.fecha,
          CASE
            WHEN ctm.codigo = 'VACACIONES' THEN 'V'
            WHEN ctm.codigo = 'INCAPACIDAD_MEDICA' THEN 'INC'
            WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE') THEN 'P'
            WHEN j.estatusJornada = 'FALTA' THEN '0'
            WHEN j.estatusJornada = 'ABIERTA' THEN 'VAL'
            WHEN j.estatusJornada IN ('CERRADA', 'CIERRE_AUTOMATICO') THEN
              CASE
                WHEN (${Prisma.raw(effectiveMinutesExpr)}) >= 900 THEN '2'
                WHEN (${Prisma.raw(effectiveMinutesExpr)}) >= 540 THEN '1.5'
                WHEN (${Prisma.raw(effectiveMinutesExpr)}) >= 420 THEN '1'
                WHEN (${Prisma.raw(effectiveMinutesExpr)}) >= 210 THEN '.50'
                WHEN (${Prisma.raw(effectiveMinutesExpr)}) >= 90 THEN '.25'
                ELSE '0'
              END
            WHEN j.fecha IS NOT NULL THEN '0'
            ELSE '0'
          END AS valor
        FROM JornadasEmpleado j
        LEFT JOIN SolicitudesIncidencias si
          ON si.idEmpleado = j.idEmpleado
          AND j.fecha BETWEEN si.fechaInicio AND si.fechaFin
        LEFT JOIN CatTipoMovimiento ctm
          ON si.idTipoMovimiento = ctm.idTipoMovimiento
        WHERE j.fecha BETWEEN ${dateFrom} AND ${dateTo}

        UNION ALL

        SELECT
          si.idEmpleado,
          cal.fecha,
          CASE
            WHEN ctm.codigo = 'VACACIONES' THEN 'V'
            WHEN ctm.codigo = 'INCAPACIDAD_MEDICA' THEN 'INC'
            WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE') THEN 'P'
            ELSE '0'
          END AS valor
        FROM SolicitudesIncidencias si
        INNER JOIN CatTipoMovimiento ctm
          ON si.idTipoMovimiento = ctm.idTipoMovimiento
        INNER JOIN (${Prisma.raw(calendarUnionSql)}) cal
          ON cal.fecha BETWEEN si.fechaInicio AND si.fechaFin
        WHERE si.fechaInicio <= ${dateTo}
          AND si.fechaFin >= ${dateFrom}
          AND ctm.codigo IN (
            'VACACIONES',
            'INCAPACIDAD_MEDICA',
            'PERMISO_CON_GOCE',
            'PERMISO_SIN_GOCE'
          )
      ) z
      GROUP BY z.idEmpleado, z.fecha
    ) jd ON e.idEmpleado = jd.idEmpleado
    LEFT JOIN (
      SELECT
        idEmpleado,
        SUM(CASE
          WHEN estatusJornada IN ('CERRADA', 'CIERRE_AUTOMATICO') THEN
            CASE
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 900 THEN 2.00
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 540 THEN 1.50
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 420 THEN 1.00
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 210 THEN 0.50
              WHEN (CASE
                WHEN estatusJornada = 'CERRADA' THEN COALESCE(minutosTrabajados, 0)
                ELSE CASE
                  WHEN horaSalidaTeorica >= horaEntradaTeorica
                    THEN TIME_TO_SEC(TIMEDIFF(horaSalidaTeorica, horaEntradaTeorica)) / 60
                  ELSE (86400 - TIME_TO_SEC(horaEntradaTeorica)
                        + TIME_TO_SEC(horaSalidaTeorica)) / 60
                END
              END) >= 90 THEN 0.25
              ELSE 0
            END
          ELSE 0
        END) AS totalAsistencia,
        SUM(CASE WHEN COALESCE(minutosRetardo, 0) > 0
          THEN 1 ELSE 0 END) AS totalRetardos
      FROM JornadasEmpleado
      WHERE fecha BETWEEN ${dateFrom} AND ${dateTo}
      GROUP BY idEmpleado
    ) tot ON e.idEmpleado = tot.idEmpleado
    LEFT JOIN (
      SELECT
        si.idEmpleado,
        SUM(CASE WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE')
          THEN DATEDIFF(LEAST(si.fechaFin, ${dateTo}), GREATEST(si.fechaInicio, ${dateFrom})) + 1 ELSE 0 END) AS totalPermisos,
        SUM(CASE WHEN ctm.codigo = 'INCAPACIDAD_MEDICA'
          THEN DATEDIFF(LEAST(si.fechaFin, ${dateTo}), GREATEST(si.fechaInicio, ${dateFrom})) + 1 ELSE 0 END) AS totalIncapacidades,
        SUM(CASE WHEN ctm.codigo = 'VACACIONES'
          THEN DATEDIFF(LEAST(si.fechaFin, ${dateTo}), GREATEST(si.fechaInicio, ${dateFrom})) + 1 ELSE 0 END) AS totalVacaciones
      FROM SolicitudesIncidencias si
      JOIN CatTipoMovimiento ctm
        ON si.idTipoMovimiento = ctm.idTipoMovimiento
      WHERE si.fechaInicio <= ${dateTo}
        AND si.fechaFin >= ${dateFrom}
        AND GREATEST(si.fechaInicio, ${dateFrom}) <= LEAST(si.fechaFin, ${dateTo})
      GROUP BY si.idEmpleado
    ) inc_tot ON e.idEmpleado = inc_tot.idEmpleado
    GROUP BY e.idEmpleado
  `;

    return prisma.$queryRaw<Record<string, any>[]>(query);
}