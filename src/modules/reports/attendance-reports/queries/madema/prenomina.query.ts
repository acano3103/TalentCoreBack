import { Prisma } from 'generated/prisma/client';

export interface PrenominaQueryParams {
  dateFrom: string; // 'YYYY-MM-DD'
  dateTo: string;   // 'YYYY-MM-DD'
}

const DAY_NAMES_ES = ['Dom', 'Lun', 'Mar', 'Mie', 'Jue', 'Vie', 'Sab'];
const MS_DAY = 86400000;

function isValidIsoDate(dateStr: string): boolean {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const d = new Date(`${dateStr}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dateStr;
}

/**
 * Equivalente exacto de MySQL WEEK(fecha, 1):
 * semanas lunes-domingo, rango 0-53, la semana 1 es la primera con 4 o mas dias del año.
 */
function getMysqlWeekMode1(dateUtc: Date): string {
  const y = dateUtc.getUTCFullYear();
  const jan1 = Date.UTC(y, 0, 1);
  const jan1Wd = (new Date(jan1).getUTCDay() + 6) % 7; // lunes = 0
  const firstWeekStart = jan1Wd <= 3 ? jan1 - jan1Wd * MS_DAY : jan1 + (7 - jan1Wd) * MS_DAY;
  const cur = Date.UTC(y, dateUtc.getUTCMonth(), dateUtc.getUTCDate());
  const week = cur < firstWeekStart ? 0 : Math.floor((cur - firstWeekStart) / (7 * MS_DAY)) + 1;
  return String(week).padStart(2, '0');
}

export function buildPrenominaDateRange(dateFrom: string, dateTo: string): {
  dateStr: string;
  columnLabel: string;
  index: number; // posicion 1-based dentro del periodo (DATEDIFF + 1)
}[] {
  if (!isValidIsoDate(dateFrom) || !isValidIsoDate(dateTo)) {
    throw new Error('Las fechas deben tener el formato YYYY-MM-DD y ser fechas validas.');
  }

  const items: { dateStr: string; columnLabel: string; index: number }[] = [];
  const start = new Date(`${dateFrom}T00:00:00Z`);
  const end = new Date(`${dateTo}T00:00:00Z`);

  let i = 1;
  for (let cur = new Date(start); cur <= end; cur.setUTCDate(cur.getUTCDate() + 1), i++) {
    const yyyy = cur.getUTCFullYear();
    const mm = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(cur.getUTCDate()).padStart(2, '0');
    const dateStr = `${yyyy}-${mm}-${dd}`;
    const sem = getMysqlWeekMode1(cur);
    const dia = DAY_NAMES_ES[cur.getUTCDay()];
    items.push({
      dateStr,
      columnLabel: `Sem ${sem} | ${dia} ${dateStr}`,
      index: i,
    });
  }

  return items;
}

export function buildMademaPrenominaSql({ dateFrom, dateTo }: PrenominaQueryParams): Prisma.Sql {
  const days = buildPrenominaDateRange(dateFrom, dateTo);
  // Ya validadas (YYYY-MM-DD reales): es seguro incrustarlas como literales.
  const ini = dateFrom;
  const fin = dateTo;

  // =====================================================
  // 1. MINUTOS EFECTIVOS
  // =====================================================
  const minutosEfectivos = `
        CASE
          WHEN j.estatusJornada = 'CERRADA' THEN COALESCE(j.minutosTrabajados, 0)
          WHEN j.estatusJornada = 'CIERRE_AUTOMATICO' THEN COALESCE(j.minutosTrabajados, 0)
          ELSE 0
        END`;

  const minutosTot = `
        CASE
          WHEN je_tot.estatusJornada = 'CERRADA' THEN COALESCE(je_tot.minutosTrabajados, 0)
          WHEN je_tot.estatusJornada = 'CIERRE_AUTOMATICO' THEN COALESCE(je_tot.minutosTrabajados, 0)
          ELSE 0
        END`;

  // =====================================================
  // 2. SELECT INICIAL
  // =====================================================
  const selectInicial = `
        SELECT
          MAX(e.telefonoMovil) AS \`Número telefónico\`,
          MAX(cc.Codigo) AS \`Ce.Co.\`,
          MAX(hs.salarioBruto) AS \`Salario\`,
          MAX(eie.identificador) AS \`Clave_Trabajador\`,
          MAX(TRIM(CONCAT(COALESCE(e.nombre, ''), ' ',
            COALESCE(e.primerApellido, ''), ' ',
            COALESCE(e.segundoApellido, '')))) AS \`Nombre trabajador\`,
          MAX(CASE WHEN TIME(he.HoraEntrada) < '14:00:00'
            THEN 'MAT' ELSE 'VESP' END) AS \`Turno\`,
          MAX(eie.empresaOrigen) AS \`Registro Patronal\`,
          MAX(ce.razon_social) AS \`Razón social\`,
          MAX(cs.Descripcion) AS \`Servicio\`,
          MAX(cp.NombrePuesto) AS \`Puesto\`,
    `;

  // =====================================================
  // 3. COLUMNAS DINAMICAS POR DIA
  // =====================================================
  const colsDias =
    days.length > 0
      ? days
        .map(
          (d) => `
        COALESCE(MAX(CASE WHEN CAST('${d.dateStr}' AS DATE)
          BETWEEN tr.fechaDesde AND tr.fechaHasta
          THEN CASE CAST('${d.dateStr}' AS DATE)
            WHEN e.fechaReingreso THEN 'RI'
            WHEN e.fechaIngreso THEN 'NI' END END),
          CASE
            WHEN MAX(tr.fechaMarca) = CAST('${d.dateStr}' AS DATE)
              THEN MAX(tr.marca)
            WHEN CAST('${d.dateStr}' AS DATE)
              NOT BETWEEN MAX(tr.fechaDesde) AND MAX(tr.fechaHasta)
              THEN ''
            ELSE
              COALESCE(SUBSTRING(MAX(CASE
                WHEN jd.fecha = '${d.dateStr}'
                  THEN CONCAT('1', jd.valor)
                ELSE CONCAT('0', CASE SUBSTRING(pc.codigos, ${d.index}, 1)
                  WHEN 'D' THEN 'D' WHEN 'L' THEN '0' ELSE '' END)
              END), 2), '0')
          END) AS \`${d.columnLabel}\``,
        )
        .join(', ')
      : `MAX('0') AS \`Sin_Dias\``;

  // =====================================================
  // 4. CALENDARIO DINAMICO
  // =====================================================
  const calendario =
    days.length > 0
      ? days.map((d) => `SELECT '${d.dateStr}' AS fecha`).join(' UNION ALL ')
      : `SELECT NULL AS fecha WHERE 1 = 0`;

  // =====================================================
  // 4.1 MOVIMIENTOS VALIDOS DE CAMBIO DE SERVICIO
  // =====================================================
  const movValidos = `
        SELECT mv_mi.idMovimiento, mv_mi.idEmpleado,
          mv_mi.idSiteAnterior, mv_mi.idSiteNuevo,
          mv_mi.idPuestoAnterior, mv_mi.idPuestoNuevo,
          mv_mi.idAreaAnterior, mv_mi.idAreaNueva,
          DATE(CONVERT_TZ(mv_mi.fechaRegistro, @@session.time_zone, '-06:00')) AS fechaMovimiento
        FROM MovimientosInternos mv_mi
        INNER JOIN CatTipoMovimiento mv_ctm
          ON mv_ctm.idTipoMovimiento = mv_mi.idTipoMovimiento
        WHERE mv_mi.estatus = 'APROBADA'
          AND mv_ctm.codigo IN ('REUBICACION_GEOGRAFICA', 'CAMBIO_AREA')
          AND mv_mi.idSiteAnterior IS NOT NULL
          AND mv_mi.idSiteNuevo IS NOT NULL
          AND mv_mi.idSiteAnterior <> mv_mi.idSiteNuevo
          AND DATE(CONVERT_TZ(mv_mi.fechaRegistro, @@session.time_zone, '-06:00'))
            BETWEEN '${ini}' AND '${fin}'
    `;

  // =====================================================
  // 4.2 EMPLEADOS CON EXACTAMENTE UN MOVIMIENTO VALIDO
  // =====================================================
  const movUnico = `
        SELECT mvv.idMovimiento, mvv.idEmpleado,
          mvv.idSiteAnterior, mvv.idSiteNuevo,
          mvv.idPuestoAnterior, mvv.idPuestoNuevo,
          mvv.idAreaAnterior, mvv.idAreaNueva,
          mvv.fechaMovimiento
        FROM (${movValidos}) mvv
        INNER JOIN (
          SELECT mvc.idEmpleado, MIN(mvc.idMovimiento) AS idMovimiento
          FROM (${movValidos}) mvc
          GROUP BY mvc.idEmpleado
          HAVING COUNT(*) = 1
        ) mvu ON mvu.idMovimiento = mvv.idMovimiento
    `;

  // =====================================================
  // 4.3 TRAMOS POR EMPLEADO
  // =====================================================
  const tramos = `
        SELECT e_tr.idEmpleado AS idEmpleado,
          1 AS orden,
          0 AS conCambio,
          e_tr.idSite AS idSite,
          e_tr.idPuesto AS idPuesto,
          CAST(NULL AS SIGNED) AS idArea,
          CAST('${ini}' AS DATE) AS fechaDesde,
          CAST('${fin}' AS DATE) AS fechaHasta,
          CAST(NULL AS CHAR(2)) AS marca,
          CAST(NULL AS DATE) AS fechaMarca
        FROM Empleados e_tr
        LEFT JOIN (${movUnico}) mu_tr
          ON mu_tr.idEmpleado = e_tr.idEmpleado
        WHERE mu_tr.idEmpleado IS NULL

        UNION ALL

        SELECT mu_a.idEmpleado,
          1,
          1,
          mu_a.idSiteAnterior,
          mu_a.idPuestoAnterior,
          mu_a.idAreaAnterior,
          CAST('${ini}' AS DATE),
          DATE_SUB(mu_a.fechaMovimiento, INTERVAL 1 DAY),
          'C',
          mu_a.fechaMovimiento
        FROM (${movUnico}) mu_a

        UNION ALL

        SELECT mu_b.idEmpleado,
          2,
          1,
          mu_b.idSiteNuevo,
          mu_b.idPuestoNuevo,
          mu_b.idAreaNueva,
          mu_b.fechaMovimiento,
          CAST('${fin}' AS DATE),
          'C1',
          mu_b.fechaMovimiento
        FROM (${movUnico}) mu_b
    `;

  // =====================================================
  // 4.4 PROGRAMACION POR EMPLEADO Y DIA
  // =====================================================
  const prog = `
        SELECT e_pg.idEmpleado AS idEmpleado,
          CAST(c_pg.fecha AS DATE) AS fecha,
          CASE
            WHEN cal_pg.numExcepciones > 1 THEN 'CALENDARIO_AMBIGUO'
            WHEN cal_pg.tipoDia = 'DESCANSO' THEN 'DESCANSO_ESPECIAL'
            WHEN cal_pg.tipoDia = 'LABORAL' THEN 'LABORAL_ESPECIAL'
            WHEN hab_pg.incompletos > 0 THEN 'HABITUAL_INDETERMINADO'
            WHEN hab_pg.completos >= 1 THEN 'LABORAL_HABITUAL'
            WHEN hab_pg.idEmpleado IS NULL
              AND pat_pg.diasLaborales >= 1
              AND pat_pg.gruposNoReconocidos = 0 THEN 'DESCANSO_HABITUAL'
            ELSE 'NO_LABORAL'
          END AS tipoDia,
          CASE
            WHEN cal_pg.numExcepciones > 1 THEN NULL
            WHEN cal_pg.tipoDia = 'LABORAL' THEN det_pg.HoraEntrada
            WHEN cal_pg.tipoDia = 'DESCANSO' THEN NULL
            WHEN hab_pg.incompletos = 0 AND hab_pg.horariosDistintos = 1 THEN hab_pg.HoraEntrada
            ELSE NULL
          END AS horaEntradaProg,
          CASE
            WHEN cal_pg.numExcepciones > 1 THEN NULL
            WHEN cal_pg.tipoDia = 'LABORAL' THEN det_pg.HoraSalida
            WHEN cal_pg.tipoDia = 'DESCANSO' THEN NULL
            WHEN hab_pg.incompletos = 0 AND hab_pg.horariosDistintos = 1 THEN hab_pg.HoraSalida
            ELSE NULL
          END AS horaSalidaProg,
          CASE WHEN hab_pg.completos >= 1 THEN 1 ELSE 0 END AS habCompletos
        FROM Empleados e_pg
        CROSS JOIN (${calendario}) c_pg

        LEFT JOIN (
          SELECT c1.idEmpleado, c1.fecha,
            COUNT(*) AS numExcepciones,
            CASE WHEN COUNT(*) = 1 THEN MIN(c1.idCalendario) END AS idCalendario,
            CASE WHEN COUNT(*) = 1 THEN MIN(c1.tipoDia) END AS tipoDia
          FROM CalendarioLaboralEmpleado c1
          WHERE c1.tipoDia IN ('DESCANSO', 'LABORAL')
            AND c1.fecha BETWEEN '${ini}' AND '${fin}'
          GROUP BY c1.idEmpleado, c1.fecha
        ) cal_pg ON cal_pg.idEmpleado = e_pg.idEmpleado
          AND cal_pg.fecha = CAST(c_pg.fecha AS DATE)

        LEFT JOIN (
          SELECT d1.idCalendario,
            MIN(d1.HoraEntrada) AS HoraEntrada, MIN(d1.HoraSalida) AS HoraSalida
          FROM DetalleCalendarioLaboralEmpleado d1
          WHERE d1.numeroTurno = 1
          GROUP BY d1.idCalendario
          HAVING COUNT(*) = 1
        ) det_pg ON det_pg.idCalendario = cal_pg.idCalendario

        LEFT JOIN (
          SELECT x1.idEmpleado, x1.numDia,
            SUM(x1.completo) AS completos,
            SUM(1 - x1.completo) AS incompletos,
            COUNT(DISTINCT CASE WHEN x1.completo = 1
              THEN CONCAT(x1.HoraEntrada, '|', x1.HoraSalida) END) AS horariosDistintos,
            MIN(x1.HoraEntrada) AS HoraEntrada,
            MIN(x1.HoraSalida) AS HoraSalida
          FROM (
            SELECT h1.idEmpleado, h1.HoraEntrada, h1.HoraSalida,
              CASE WHEN h1.HoraEntrada IS NOT NULL AND h1.HoraSalida IS NOT NULL
                THEN 1 ELSE 0 END AS completo,
              CASE
                WHEN UPPER(TRIM(h1.DiaSemana)) IN ('DOMINGO', 'DOM') THEN 1
                WHEN UPPER(TRIM(h1.DiaSemana)) IN ('LUNES', 'LUN') THEN 2
                WHEN UPPER(TRIM(h1.DiaSemana)) IN ('MARTES', 'MAR') THEN 3
                WHEN UPPER(TRIM(h1.DiaSemana)) IN ('MIERCOLES', 'MIE') THEN 4
                WHEN UPPER(TRIM(h1.DiaSemana)) IN ('JUEVES', 'JUE') THEN 5
                WHEN UPPER(TRIM(h1.DiaSemana)) IN ('VIERNES', 'VIE') THEN 6
                WHEN UPPER(TRIM(h1.DiaSemana)) IN ('SABADO', 'SAB') THEN 7
                ELSE NULL
              END AS numDia
            FROM HorariosEmpleado h1
          ) x1
          WHERE x1.numDia IS NOT NULL
          GROUP BY x1.idEmpleado, x1.numDia
        ) hab_pg ON hab_pg.idEmpleado = e_pg.idEmpleado
          AND hab_pg.numDia = DAYOFWEEK(CAST(c_pg.fecha AS DATE))

        LEFT JOIN (
          SELECT y2.idEmpleado,
            SUM(CASE WHEN y2.numDia IS NOT NULL AND y2.incompletos = 0
              AND y2.completos >= 1 THEN 1 ELSE 0 END) AS diasLaborales,
            SUM(CASE WHEN y2.numDia IS NULL THEN y2.registros ELSE 0 END) AS gruposNoReconocidos
          FROM (
            SELECT x2.idEmpleado, x2.numDia, COUNT(*) AS registros,
              SUM(x2.completo) AS completos, SUM(1 - x2.completo) AS incompletos
            FROM (
              SELECT h2.idEmpleado,
                CASE WHEN h2.HoraEntrada IS NOT NULL AND h2.HoraSalida IS NOT NULL
                  THEN 1 ELSE 0 END AS completo,
                CASE
                  WHEN UPPER(TRIM(h2.DiaSemana)) IN ('DOMINGO', 'DOM') THEN 1
                  WHEN UPPER(TRIM(h2.DiaSemana)) IN ('LUNES', 'LUN') THEN 2
                  WHEN UPPER(TRIM(h2.DiaSemana)) IN ('MARTES', 'MAR') THEN 3
                  WHEN UPPER(TRIM(h2.DiaSemana)) IN ('MIERCOLES', 'MIE') THEN 4
                  WHEN UPPER(TRIM(h2.DiaSemana)) IN ('JUEVES', 'JUE') THEN 5
                  WHEN UPPER(TRIM(h2.DiaSemana)) IN ('VIERNES', 'VIE') THEN 6
                  WHEN UPPER(TRIM(h2.DiaSemana)) IN ('SABADO', 'SAB') THEN 7
                  ELSE NULL
                END AS numDia
              FROM HorariosEmpleado h2
            ) x2
            GROUP BY x2.idEmpleado, x2.numDia
          ) y2
          GROUP BY y2.idEmpleado
        ) pat_pg ON pat_pg.idEmpleado = e_pg.idEmpleado
    `;

  // =====================================================
  // 4.5 DIAS CON INCIDENCIA V / INC / P
  // =====================================================
  const incDia = `
        SELECT DISTINCT si_d.idEmpleado, CAST(cal_d.fecha AS DATE) AS fecha
        FROM SolicitudesIncidencias si_d
        INNER JOIN CatTipoMovimiento ctm_d
          ON si_d.idTipoMovimiento = ctm_d.idTipoMovimiento
        INNER JOIN (${calendario}) cal_d
          ON cal_d.fecha BETWEEN si_d.fechaInicio AND si_d.fechaFin
        WHERE ctm_d.codigo IN (
          'VACACIONES',
          'INCAPACIDAD_MEDICA',
          'PERMISO_CON_GOCE',
          'PERMISO_SIN_GOCE'
        )
    `;

  // =====================================================
  // 4.6 PROGRAMACION COMPACTA POR EMPLEADO
  // =====================================================
  const progCodigos = `
        SELECT pgc.idEmpleado,
          GROUP_CONCAT(CASE pgc.tipoDia
            WHEN 'DESCANSO_ESPECIAL' THEN 'D'
            WHEN 'DESCANSO_HABITUAL' THEN 'D'
            WHEN 'LABORAL_ESPECIAL' THEN 'L'
            WHEN 'LABORAL_HABITUAL' THEN 'L'
            ELSE 'N' END
            ORDER BY pgc.fecha SEPARATOR '') AS codigos
        FROM (${prog}) pgc
        GROUP BY pgc.idEmpleado
    `;

  // =====================================================
  // 4.7 CIERRE_AUTOMATICO CON MARCACION REAL DE SALIDA
  // =====================================================
  const salReal = `
        SELECT ra_s.idJornada
        FROM RegistrosAsistencia ra_s
        INNER JOIN JornadasEmpleado je_s
          ON je_s.idJornada = ra_s.idJornada
        WHERE je_s.estatusJornada = 'CIERRE_AUTOMATICO'
          AND je_s.fecha BETWEEN '${ini}' AND '${fin}'
          AND ra_s.tipo = 'SALIDA'
          AND ra_s.estatusProcesamiento NOT IN ('DUPLICADO', 'RECHAZADO', 'ANULADO')
        GROUP BY ra_s.idJornada
    `;

  // =====================================================
  // 4.8 MODALIDAD SEMANAL 0.25 / 0.5 Y AP
  // =====================================================
  const digits =
    '(SELECT 0 i UNION SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7 UNION SELECT 8 UNION SELECT 9)';

  const modAp = `
        WITH
        mp_p AS (SELECT CAST('${ini}' AS DATE) AS ini, CAST('${fin}' AS DATE) AS fin),
        mp_rango AS (SELECT mp_p.ini - INTERVAL WEEKDAY(mp_p.ini) DAY AS desde,
          mp_p.fin + INTERVAL (6 - WEEKDAY(mp_p.fin)) DAY AS hasta FROM mp_p),
        mp_dias AS (
          SELECT ADDDATE(r.desde, t3.i*1000 + t2.i*100 + t1.i*10 + t0.i) AS fecha
          FROM mp_rango r, ${digits} t0, ${digits} t1, ${digits} t2, ${digits} t3
          WHERE ADDDATE(r.desde, t3.i*1000 + t2.i*100 + t1.i*10 + t0.i) <= r.hasta),
        mp_hab AS (
          SELECT x.idEmpleado, x.numDia, COUNT(*) AS registros,
            SUM(x.HoraEntrada IS NULL OR x.HoraSalida IS NULL) AS incompletos,
            COUNT(DISTINCT CONCAT(x.HoraEntrada, '|', x.HoraSalida)) AS distintos,
            MIN(x.HoraEntrada) AS entH, MIN(x.HoraSalida) AS salH
          FROM (SELECT h1.idEmpleado, h1.HoraEntrada, h1.HoraSalida,
            CASE WHEN UPPER(TRIM(h1.DiaSemana)) IN ('DOMINGO','DOM') THEN 1 WHEN UPPER(TRIM(h1.DiaSemana)) IN ('LUNES','LUN') THEN 2 WHEN UPPER(TRIM(h1.DiaSemana)) IN ('MARTES','MAR') THEN 3 WHEN UPPER(TRIM(h1.DiaSemana)) IN ('MIERCOLES','MIE') THEN 4 WHEN UPPER(TRIM(h1.DiaSemana)) IN ('JUEVES','JUE') THEN 5 WHEN UPPER(TRIM(h1.DiaSemana)) IN ('VIERNES','VIE') THEN 6 WHEN UPPER(TRIM(h1.DiaSemana)) IN ('SABADO','SAB') THEN 7 END AS numDia
            FROM HorariosEmpleado h1) x
          WHERE x.numDia IS NOT NULL
          GROUP BY x.idEmpleado, x.numDia),
        mp_cal AS (
          SELECT c1.idEmpleado, c1.fecha, COUNT(*) AS numExcepciones,
            CASE WHEN COUNT(*) = 1 THEN MIN(c1.tipoDia) END AS tipoDia,
            CASE WHEN COUNT(*) = 1 THEN MIN(c1.idCalendario) END AS idCalendario
          FROM CalendarioLaboralEmpleado c1, mp_rango
          WHERE c1.tipoDia IN ('DESCANSO','LABORAL')
            AND c1.fecha BETWEEN mp_rango.desde AND mp_rango.hasta
          GROUP BY c1.idEmpleado, c1.fecha),
        mp_det AS (
          SELECT d1.idCalendario, MIN(d1.HoraEntrada) AS entC, MIN(d1.HoraSalida) AS salC
          FROM DetalleCalendarioLaboralEmpleado d1
          WHERE d1.numeroTurno = 1
          GROUP BY d1.idCalendario
          HAVING COUNT(*) = 1),
        mp_jor AS (
          SELECT j1.idEmpleado, j1.fecha, COUNT(*) AS numJornadas, MIN(j1.idJornada) AS idJornada,
            MIN(j1.horaEntradaTeorica) AS entT, MIN(j1.horaSalidaTeorica) AS salT,
            SUM(j1.horaEntradaTeorica IS NULL) AS entNull, SUM(j1.horaSalidaTeorica IS NULL) AS salNull
          FROM JornadasEmpleado j1, mp_rango
          WHERE j1.fecha BETWEEN mp_rango.desde AND mp_rango.hasta
          GROUP BY j1.idEmpleado, j1.fecha),
        mp_dia0 AS (
          SELECT e1.idEmpleado, d.fecha, YEARWEEK(d.fecha, 1) AS semana,
            jr.numJornadas, jr.idJornada, jr.entT, jr.salT, jr.entNull, jr.salNull,
            CASE
              WHEN cl.numExcepciones > 1 THEN 'CALENDARIO_AMBIGUO'
              WHEN cl.tipoDia = 'DESCANSO' THEN 'DESCANSO_ESPECIAL'
              WHEN cl.tipoDia = 'LABORAL' THEN 'PROG_ESPECIAL'
              WHEN hb.idEmpleado IS NOT NULL THEN 'PROG_HABITUAL'
              ELSE 'NO_PROGRAMADO'
            END AS programacion,
            CASE WHEN cl.tipoDia = 'LABORAL' THEN dt.entC
              WHEN hb.incompletos = 0 AND hb.distintos = 1 THEN hb.entH END AS refEnt,
            CASE WHEN cl.tipoDia = 'LABORAL' THEN dt.salC
              WHEN hb.incompletos = 0 AND hb.distintos = 1 THEN hb.salH END AS refSal
          FROM Empleados e1
          CROSS JOIN mp_dias d
          LEFT JOIN mp_jor jr ON jr.idEmpleado = e1.idEmpleado AND jr.fecha = d.fecha
          LEFT JOIN mp_hab hb ON hb.idEmpleado = e1.idEmpleado AND hb.numDia = DAYOFWEEK(d.fecha)
          LEFT JOIN mp_cal cl ON cl.idEmpleado = e1.idEmpleado AND cl.fecha = d.fecha
          LEFT JOIN mp_det dt ON dt.idCalendario = cl.idCalendario),
        mp_dia AS (
          SELECT z0.*,
            CASE
              WHEN z0.numJornadas > 1 THEN 'JORNADA_DUPLICADA'
              WHEN z0.programacion = 'CALENDARIO_AMBIGUO' THEN 'CALENDARIO_AMBIGUO'
              WHEN z0.programacion IN ('NO_PROGRAMADO','DESCANSO_ESPECIAL') THEN
                CASE WHEN z0.idJornada IS NULL THEN 'DESCANSO' ELSE 'JORNADA_SIN_PROGRAMACION' END
              WHEN z0.idJornada IS NULL THEN 'PROG_SIN_JORNADA'
              WHEN z0.entNull = 1 AND z0.salNull = 1 THEN 'PROG_TEORICO_FALTANTE'
              WHEN z0.entNull + z0.salNull = 1 THEN 'PROG_TEORICO_INCOMPLETO'
              WHEN z0.salT = z0.entT THEN 'PROG_ENTRADA_IGUAL_SALIDA'
              WHEN z0.salT < z0.entT THEN 'PROG_HISTORICO_CRUZA'
              ELSE 'PROG_HISTORICO'
            END AS estadoDia,
            CASE WHEN z0.salT > z0.entT THEN TIME_TO_SEC(TIMEDIFF(z0.salT, z0.entT)) / 60
              WHEN z0.salT < z0.entT THEN TIME_TO_SEC(TIMEDIFF(z0.salT, z0.entT)) / 60 + 1440 END AS minTeorico,
            CASE WHEN z0.refSal > z0.refEnt THEN TIME_TO_SEC(TIMEDIFF(z0.refSal, z0.refEnt)) / 60
              WHEN z0.refSal < z0.refEnt THEN TIME_TO_SEC(TIMEDIFF(z0.refSal, z0.refEnt)) / 60 + 1440 END AS minRespaldo,
            CASE
              WHEN z0.refEnt IS NULL OR z0.refSal IS NULL OR z0.refEnt = z0.refSal THEN 'SIN_REFERENCIA'
              WHEN z0.entT = z0.refEnt AND z0.salT = z0.refSal THEN 'COINCIDE'
              ELSE 'DIFIERE'
            END AS comparacionActual
          FROM mp_dia0 z0),
        mp_diaF AS (
          SELECT z1.*,
            CASE
              WHEN z1.estadoDia IN ('PROG_HISTORICO','PROG_HISTORICO_CRUZA') THEN 'HISTORICO'
              WHEN z1.estadoDia = 'PROG_SIN_JORNADA' AND z1.minRespaldo IS NOT NULL THEN 'RESPALDO'
              WHEN z1.estadoDia = 'PROG_SIN_JORNADA' THEN 'SIN_RESPALDO'
            END AS fuente,
            CASE
              WHEN z1.estadoDia IN ('PROG_HISTORICO','PROG_HISTORICO_CRUZA') THEN z1.minTeorico
              WHEN z1.estadoDia = 'PROG_SIN_JORNADA' THEN z1.minRespaldo
            END AS minDia,
            CASE
              WHEN z1.estadoDia IN ('PROG_HISTORICO','PROG_HISTORICO_CRUZA')
                THEN (z1.minTeorico = 240 OR (z1.entT = '10:00:00' AND z1.salT = '15:00:00'))
              WHEN z1.estadoDia = 'PROG_SIN_JORNADA' AND z1.minRespaldo IS NOT NULL
                THEN (z1.minRespaldo = 240 OR (z1.refEnt = '10:00:00' AND z1.refSal = '15:00:00'))
            END AS duracionAdmitida05
          FROM mp_dia z1),
        mp_sem AS (
          SELECT z2.idEmpleado, z2.semana,
            SUM(LEFT(z2.estadoDia, 5) = 'PROG_' OR z2.estadoDia IN ('JORNADA_DUPLICADA','CALENDARIO_AMBIGUO')) AS diasProgramados,
            SUM(z2.fuente = 'HISTORICO') AS diasHistorico,
            SUM(z2.fuente = 'RESPALDO') AS diasRespaldo,
            SUM(z2.fuente = 'SIN_RESPALDO') AS diasSinRespaldo,
            SUM(z2.fuente = 'HISTORICO' AND z2.comparacionActual = 'DIFIERE') AS diasHistDifiere,
            SUM(z2.fuente = 'HISTORICO' AND z2.comparacionActual = 'SIN_REFERENCIA') AS diasHistSinReferencia,
            SUM(z2.estadoDia IN ('PROG_TEORICO_FALTANTE','PROG_TEORICO_INCOMPLETO',
              'PROG_ENTRADA_IGUAL_SALIDA','JORNADA_DUPLICADA','CALENDARIO_AMBIGUO')) AS diasInvalidos,
            SUM(z2.minDia) AS minSemana,
            SUM(z2.fuente IN ('HISTORICO','RESPALDO') AND z2.duracionAdmitida05 = 0) AS diasNo4h
          FROM mp_diaF z2
          GROUP BY z2.idEmpleado, z2.semana),
        mp_clas AS (
          SELECT z3.idEmpleado, z3.semana, z3.diasProgramados, z3.minSemana, z3.diasNo4h,
            CASE
              WHEN z3.diasProgramados = 0 THEN NULL
              WHEN z3.diasInvalidos > 0 THEN 'HORARIO_INCOMPLETO_O_AMBIGUO'
              WHEN z3.diasSinRespaldo > 0 THEN 'SIN_RESPALDO_EN_HORARIOEMPLEADO'
              WHEN z3.diasRespaldo > 0 AND z3.diasHistorico = 0 THEN 'SIN_JORNADAS_PARA_VALIDAR_RESPALDO'
              WHEN z3.diasRespaldo > 0 AND z3.diasHistDifiere > 0 THEN 'HISTORICO_DIFIERE_DEL_ACTUAL'
              WHEN z3.diasRespaldo > 0 AND z3.diasHistSinReferencia > 0 THEN 'HISTORICO_SIN_REFERENCIA_ACTUAL'
            END AS motivoIndeterminada
          FROM mp_sem z3),
        mp_clasF AS (
          SELECT z4.idEmpleado, z4.semana,
            CASE
              WHEN z4.diasProgramados = 0 THEN 'SIN_DIAS_PROGRAMADOS'
              WHEN z4.motivoIndeterminada IS NOT NULL THEN 'INDETERMINADA'
              WHEN z4.minSemana = 480 THEN '0.25'
              WHEN z4.diasNo4h = 0 THEN '0.5'
              ELSE 'SIN_MODALIDAD'
            END AS modalidad
          FROM mp_clas z4),
        mp_mvh AS (
          SELECT mi.idMovimiento, mi.idEmpleado, mi.idSiteAnterior, mi.idSiteNuevo, mi.fechaRegistro,
            DATE(CONVERT_TZ(mi.fechaRegistro, @@session.time_zone, '-06:00')) AS fechaMovimiento
          FROM MovimientosInternos mi
          INNER JOIN CatTipoMovimiento ctm1 ON ctm1.idTipoMovimiento = mi.idTipoMovimiento
          INNER JOIN (SELECT DISTINCT mp_jor.idEmpleado FROM mp_jor) ej ON ej.idEmpleado = mi.idEmpleado
          WHERE mi.estatus = 'APROBADA'
            AND ctm1.codigo IN ('REUBICACION_GEOGRAFICA','CAMBIO_AREA')
            AND mi.idSiteAnterior IS NOT NULL
            AND mi.idSiteNuevo IS NOT NULL
            AND mi.idSiteAnterior <> mi.idSiteNuevo),
        mp_mvOk AS (SELECT mp_mvh.* FROM mp_mvh WHERE mp_mvh.fechaMovimiento IS NOT NULL),
        mp_nul AS (
          SELECT mp_mvh.idEmpleado, COUNT(*) AS movFechaNula
          FROM mp_mvh WHERE mp_mvh.fechaMovimiento IS NULL
          GROUP BY mp_mvh.idEmpleado),
        mp_mvDia AS (
          SELECT mp_mvOk.idEmpleado, mp_mvOk.fechaMovimiento, COUNT(*) AS movsMismaFecha
          FROM mp_mvOk
          GROUP BY mp_mvOk.idEmpleado, mp_mvOk.fechaMovimiento
          HAVING COUNT(*) > 1),
        mp_mvo AS (
          SELECT mp_mvOk.*,
            ROW_NUMBER() OVER w AS rn,
            LEAD(mp_mvOk.fechaMovimiento) OVER w AS fechaSiguiente,
            LEAD(mp_mvOk.idSiteAnterior) OVER w AS anteriorDelSiguiente
          FROM mp_mvOk
          WINDOW w AS (PARTITION BY mp_mvOk.idEmpleado
            ORDER BY mp_mvOk.fechaMovimiento, mp_mvOk.fechaRegistro, mp_mvOk.idMovimiento)),
        mp_siteInt AS (
          SELECT mp_mvo.idEmpleado, DATE '1000-01-01' AS desde,
            mp_mvo.fechaMovimiento - INTERVAL 1 DAY AS hasta,
            mp_mvo.idSiteAnterior AS idSite,
            'ANTES_DEL_PRIMER_MOVIMIENTO' AS estadoIntervalo
          FROM mp_mvo WHERE mp_mvo.rn = 1
          UNION ALL
          SELECT mp_mvo.idEmpleado, mp_mvo.fechaMovimiento,
            COALESCE(mp_mvo.fechaSiguiente - INTERVAL 1 DAY, DATE '9999-12-31'),
            mp_mvo.idSiteNuevo,
            CASE
              WHEN mp_mvo.fechaSiguiente IS NULL THEN 'ULTIMO_MOVIMIENTO'
              WHEN NOT (mp_mvo.anteriorDelSiguiente <=> mp_mvo.idSiteNuevo) THEN 'SALTO_CON_SIGUIENTE_MOVIMIENTO'
              ELSE 'COHERENTE'
            END
          FROM mp_mvo),
        mp_cadena AS (
          SELECT mp_mvo.idEmpleado, COUNT(*) AS movimientos
          FROM mp_mvo GROUP BY mp_mvo.idEmpleado),
        mp_mvPer AS (
          SELECT mp_mvOk.idEmpleado, COUNT(*) AS n,
            MIN(mp_mvOk.fechaMovimiento) AS fechaMovimiento,
            MIN(mp_mvOk.idSiteAnterior) AS idSiteAnterior,
            MIN(mp_mvOk.idSiteNuevo) AS idSiteNuevo
          FROM mp_mvOk CROSS JOIN mp_p
          WHERE mp_mvOk.fechaMovimiento BETWEEN mp_p.ini AND mp_p.fin
          GROUP BY mp_mvOk.idEmpleado),
        mp_sit AS (
          SELECT ra1.idJornada, COUNT(DISTINCT ra1.idSitioDetectado) AS sitios,
            MIN(ra1.idSitioDetectado) AS idSitio
          FROM JornadasEmpleado je1
          CROSS JOIN mp_p
          INNER JOIN RegistrosAsistencia ra1 ON ra1.idJornada = je1.idJornada
          WHERE je1.fecha BETWEEN mp_p.ini AND mp_p.fin
            AND ra1.estatusProcesamiento NOT IN ('DUPLICADO','RECHAZADO','ANULADO')
            AND ra1.idSitioDetectado IS NOT NULL
          GROUP BY ra1.idJornada),
        mp_celda AS (
          SELECT z5.idEmpleado, z5.fecha, z5.estadoDia, cf.modalidad,
            CASE WHEN mpp.n = 1 THEN
                CASE WHEN z5.fecha < mpp.fechaMovimiento THEN mpp.idSiteAnterior ELSE mpp.idSiteNuevo END
              ELSE e2.idSite END AS siteTramoSP,
            CASE WHEN cad.idEmpleado IS NULL THEN e2.idSite ELSE si2.idSite END AS siteHistorico,
            CASE
              WHEN cad.idEmpleado IS NULL AND COALESCE(nl.movFechaNula, 0) > 0 THEN 'SOLO_MOVIMIENTOS_CON_FECHA_NULA'
              WHEN cad.idEmpleado IS NULL THEN 'SIN_MOVIMIENTOS'
              WHEN mdd.idEmpleado IS NOT NULL THEN 'MOVIMIENTOS_MULTIPLES_MISMA_FECHA'
              WHEN si2.idEmpleado IS NULL THEN 'SIN_INTERVALO'
              WHEN si2.estadoIntervalo = 'ULTIMO_MOVIMIENTO' AND NOT (si2.idSite <=> e2.idSite)
                THEN 'ULTIMO_DISTINTO_DE_EMPLEADOS'
              WHEN si2.estadoIntervalo = 'ULTIMO_MOVIMIENTO' THEN 'COHERENTE'
              ELSE si2.estadoIntervalo
            END AS estadoSite,
            COALESCE(nl.movFechaNula, 0) AS movFechaNula,
            st.sitios, st.idSitio
          FROM mp_dia z5
          CROSS JOIN mp_p
          INNER JOIN Empleados e2 ON e2.idEmpleado = z5.idEmpleado
          INNER JOIN mp_clasF cf ON cf.idEmpleado = z5.idEmpleado AND cf.semana = z5.semana
          LEFT JOIN mp_cadena cad ON cad.idEmpleado = z5.idEmpleado
          LEFT JOIN mp_nul nl ON nl.idEmpleado = z5.idEmpleado
          LEFT JOIN mp_mvDia mdd ON mdd.idEmpleado = z5.idEmpleado AND mdd.fechaMovimiento = z5.fecha
          LEFT JOIN mp_siteInt si2 ON si2.idEmpleado = z5.idEmpleado AND z5.fecha BETWEEN si2.desde AND si2.hasta
          LEFT JOIN mp_mvPer mpp ON mpp.idEmpleado = z5.idEmpleado
          LEFT JOIN mp_sit st ON st.idJornada = z5.idJornada
          WHERE z5.idJornada IS NOT NULL
            AND z5.fecha BETWEEN mp_p.ini AND mp_p.fin),
        mp_prop AS (
          SELECT z6.idEmpleado, z6.fecha,
            CASE
              WHEN z6.estadoDia = 'JORNADA_DUPLICADA' THEN NULL
              WHEN z6.estadoDia IN ('PROG_HISTORICO','PROG_HISTORICO_CRUZA')
                AND z6.modalidad IN ('0.5','0.25')
                AND z6.idSitio IS NOT NULL
                AND z6.sitios = 1
                AND z6.siteHistorico IS NOT NULL
                AND z6.idSitio <> z6.siteHistorico
                AND z6.estadoSite NOT IN ('SALTO_CON_SIGUIENTE_MOVIMIENTO','ULTIMO_DISTINTO_DE_EMPLEADOS',
                  'SIN_INTERVALO','SOLO_MOVIMIENTOS_CON_FECHA_NULA','MOVIMIENTOS_MULTIPLES_MISMA_FECHA')
                AND z6.movFechaNula = 0 THEN CONCAT('AP', z6.modalidad)
              WHEN z6.estadoDia IN ('PROG_HISTORICO','PROG_HISTORICO_CRUZA')
                AND z6.modalidad IN ('0.5','0.25') THEN z6.modalidad
              WHEN z6.idSitio IS NOT NULL
                AND z6.sitios = 1
                AND z6.siteHistorico IS NOT NULL
                AND z6.idSitio <> z6.siteHistorico
                AND z6.estadoSite NOT IN ('SALTO_CON_SIGUIENTE_MOVIMIENTO','ULTIMO_DISTINTO_DE_EMPLEADOS',
                  'SIN_INTERVALO','SOLO_MOVIMIENTOS_CON_FECHA_NULA','MOVIMIENTOS_MULTIPLES_MISMA_FECHA')
                AND z6.movFechaNula = 0 THEN 'AP'
            END AS valorNuevo
          FROM mp_celda z6)
        SELECT mp_prop.idEmpleado, mp_prop.fecha, MAX(mp_prop.valorNuevo) AS valorNuevo
        FROM mp_prop
        WHERE mp_prop.valorNuevo IS NOT NULL
        GROUP BY mp_prop.idEmpleado, mp_prop.fecha
    `;

  // =====================================================
  // 5. UNIFICAR JORNADAS E INCIDENCIAS DIARIAS
  // =====================================================
  const joinsDias = `
        LEFT JOIN (
          SELECT z.idEmpleado, z.fecha,
            MAX(z.valor) AS valor
          FROM (
            SELECT j.idEmpleado, j.fecha,
              CASE
                WHEN ctm.codigo = 'VACACIONES' THEN 'V'
                WHEN ctm.codigo = 'INCAPACIDAD_MEDICA' THEN 'INC'
                WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE') THEN 'P'

                WHEN COALESCE(j.estatusJornada, '') NOT IN ('CERRADA', 'CIERRE_AUTOMATICO')
                  AND pg.tipoDia IN ('NO_LABORAL', 'HABITUAL_INDETERMINADO', 'CALENDARIO_AMBIGUO',
                    'DESCANSO_HABITUAL')
                  AND inc_j.idEmpleado IS NULL THEN 'VALH'

                WHEN j.estatusJornada = 'ABIERTA' THEN 'VAL'
                WHEN pg.tipoDia = 'DESCANSO_ESPECIAL' THEN 'D'

                WHEN j.estatusJornada = 'CIERRE_AUTOMATICO'
                  AND pg.tipoDia IN ('NO_LABORAL', 'HABITUAL_INDETERMINADO', 'CALENDARIO_AMBIGUO',
                    'DESCANSO_HABITUAL')
                  AND inc_j.idEmpleado IS NULL THEN 'VALH'
                WHEN j.estatusJornada = 'CIERRE_AUTOMATICO'
                  AND (sal_j.idJornada IS NULL
                    OR j.horaEntradaReal IS NULL
                    OR j.horaSalidaReal IS NULL
                    OR j.horaEntradaReal > j.horaSalidaReal)
                  AND inc_j.idEmpleado IS NULL THEN 'VAL'

                WHEN j.estatusJornada IN ('CERRADA', 'CIERRE_AUTOMATICO')
                  AND j.horaEntradaReal IS NOT NULL
                  AND j.horaSalidaReal IS NOT NULL
                  AND (j.estatusJornada = 'CERRADA'
                    OR (pg.tipoDia IN ('LABORAL_ESPECIAL', 'LABORAL_HABITUAL')
                      AND sal_j.idJornada IS NOT NULL
                      AND j.horaEntradaReal <= j.horaSalidaReal)) THEN
                  COALESCE(md_j.valorNuevo,
                    CASE
                      WHEN (${minutosEfectivos}) >= 900 THEN '2'
                      WHEN (${minutosEfectivos}) >= 540 THEN '1.5'
                      WHEN (${minutosEfectivos}) >= 420 THEN '1'
                      WHEN (${minutosEfectivos}) >= 210 THEN '.50'
                      WHEN (${minutosEfectivos}) >= 90 THEN '.25'
                      ELSE '0'
                    END)

                WHEN pg.tipoDia IN ('LABORAL_ESPECIAL', 'LABORAL_HABITUAL') THEN '0'
                WHEN pg.tipoDia = 'HABITUAL_INDETERMINADO' AND pg.habCompletos = 1 THEN '0'
                ELSE ''
              END AS valor

            FROM JornadasEmpleado j

            LEFT JOIN (${prog}) pg
              ON pg.idEmpleado = j.idEmpleado
              AND pg.fecha = j.fecha

            LEFT JOIN (${incDia}) inc_j
              ON inc_j.idEmpleado = j.idEmpleado
              AND inc_j.fecha = j.fecha

            LEFT JOIN (${salReal}) sal_j
              ON sal_j.idJornada = j.idJornada

            LEFT JOIN (${modAp}) md_j
              ON md_j.idEmpleado = j.idEmpleado
              AND md_j.fecha = j.fecha

            LEFT JOIN SolicitudesIncidencias si
              ON si.idEmpleado = j.idEmpleado
              AND j.fecha BETWEEN si.fechaInicio AND si.fechaFin

            LEFT JOIN CatTipoMovimiento ctm
              ON si.idTipoMovimiento = ctm.idTipoMovimiento

            WHERE j.fecha BETWEEN '${ini}' AND '${fin}'

            UNION ALL

            SELECT si.idEmpleado, cal.fecha,
              CASE
                WHEN ctm.codigo = 'VACACIONES' THEN 'V'
                WHEN ctm.codigo = 'INCAPACIDAD_MEDICA' THEN 'INC'
                WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE') THEN 'P'
                ELSE '0'
              END AS valor

            FROM SolicitudesIncidencias si

            INNER JOIN CatTipoMovimiento ctm
              ON si.idTipoMovimiento = ctm.idTipoMovimiento

            INNER JOIN (${calendario}) cal
              ON cal.fecha BETWEEN si.fechaInicio AND si.fechaFin

            WHERE si.fechaInicio <= '${fin}'
              AND si.fechaFin >= '${ini}'
              AND ctm.codigo IN (
                'VACACIONES',
                'INCAPACIDAD_MEDICA',
                'PERMISO_CON_GOCE',
                'PERMISO_SIN_GOCE'
              )
          ) z
          GROUP BY z.idEmpleado, z.fecha
        ) jd ON e.idEmpleado = jd.idEmpleado
          AND CAST(jd.fecha AS DATE) BETWEEN tr.fechaDesde AND tr.fechaHasta
    `;

  // =====================================================
  // 6. CONSULTA FINAL
  // =====================================================
  const sqlText = `
        ${selectInicial}
        ${colsDias},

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

        INNER JOIN (${tramos}) tr
          ON tr.idEmpleado = e.idEmpleado

        LEFT JOIN (${progCodigos}) pc
          ON pc.idEmpleado = e.idEmpleado

        LEFT JOIN CatEmpresas ce ON e.idEmpresa = ce.idEmpresa
        LEFT JOIN CatPuestos cp ON tr.idPuesto = cp.idPuesto
        LEFT JOIN CatSites cs ON tr.idSite = cs.idSite
        LEFT JOIN CatRegistrosPatronales crp ON cs.idRegistroPatronal = crp.idRegistroPatronal
        LEFT JOIN RelAreasUbicaciones rau ON rau.idSite = cs.idSite
          AND rau.idArea = CASE WHEN tr.conCambio = 1 THEN tr.idArea ELSE cp.idArea END
        LEFT JOIN CatCentroCostos cc ON rau.idCentroCostos = cc.idCentroCostos
        LEFT JOIN HistorialSalarios hs ON e.idEmpleado = hs.idEmpleado
        LEFT JOIN EmpleadoIdentificadoresExternos eie
          ON eie.idEmpleado = e.idEmpleado
          AND eie.activo = 1

        LEFT JOIN (
          SELECT idEmpleado, HoraEntrada
          FROM HorariosEmpleado
          WHERE UPPER(TRIM(DiaSemana)) IN ('LUNES', 'LUN')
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

        ${joinsDias}

        LEFT JOIN (
          SELECT je_tot.idEmpleado, tr_tot.orden,

          SUM(CASE
            WHEN je_tot.estatusJornada IN ('CERRADA', 'CIERRE_AUTOMATICO')
              AND je_tot.horaEntradaReal IS NOT NULL
              AND je_tot.horaSalidaReal IS NOT NULL
              AND NOT (
                pg_tot.tipoDia = 'DESCANSO_ESPECIAL'
                AND inc_d.idEmpleado IS NULL
                AND NOT (tr_tot.fechaMarca IS NOT NULL AND je_tot.fecha = tr_tot.fechaMarca)
              )
              AND (je_tot.estatusJornada = 'CERRADA'
                OR (pg_tot.tipoDia IN ('LABORAL_ESPECIAL', 'LABORAL_HABITUAL')
                  AND sal_t.idJornada IS NOT NULL
                  AND je_tot.horaEntradaReal <= je_tot.horaSalidaReal)) THEN
              CASE
                WHEN (${minutosTot}) >= 900 THEN 2.00
                WHEN (${minutosTot}) >= 540 THEN 1.50
                WHEN (${minutosTot}) >= 420 THEN 1.00
                WHEN (${minutosTot}) >= 210 THEN 0.50
                WHEN (${minutosTot}) >= 90 THEN 0.25
                ELSE 0
              END
            ELSE 0
          END) AS totalAsistencia,

          SUM(CASE WHEN COALESCE(je_tot.minutosRetardo, 0) > 0
            THEN 1 ELSE 0 END) AS totalRetardos

          FROM JornadasEmpleado je_tot
          INNER JOIN (${tramos}) tr_tot
            ON tr_tot.idEmpleado = je_tot.idEmpleado
            AND je_tot.fecha BETWEEN tr_tot.fechaDesde AND tr_tot.fechaHasta
          LEFT JOIN (${prog}) pg_tot
            ON pg_tot.idEmpleado = je_tot.idEmpleado
            AND pg_tot.fecha = je_tot.fecha
          LEFT JOIN (${incDia}) inc_d
            ON inc_d.idEmpleado = je_tot.idEmpleado
            AND inc_d.fecha = je_tot.fecha
          LEFT JOIN (${salReal}) sal_t
            ON sal_t.idJornada = je_tot.idJornada
          WHERE je_tot.fecha BETWEEN '${ini}' AND '${fin}'
          GROUP BY je_tot.idEmpleado, tr_tot.orden
        ) tot ON e.idEmpleado = tot.idEmpleado
          AND tot.orden = tr.orden

        LEFT JOIN (
          SELECT si.idEmpleado, tr_inc.orden,

          SUM(CASE WHEN ctm.codigo IN ('PERMISO_CON_GOCE', 'PERMISO_SIN_GOCE')
            THEN DATEDIFF(LEAST(si.fechaFin, '${fin}', tr_inc.fechaHasta),
              GREATEST(si.fechaInicio, '${ini}', tr_inc.fechaDesde)) + 1 ELSE 0 END) AS totalPermisos,

          SUM(CASE WHEN ctm.codigo = 'INCAPACIDAD_MEDICA'
            THEN DATEDIFF(LEAST(si.fechaFin, '${fin}', tr_inc.fechaHasta),
              GREATEST(si.fechaInicio, '${ini}', tr_inc.fechaDesde)) + 1 ELSE 0 END) AS totalIncapacidades,

          SUM(CASE WHEN ctm.codigo = 'VACACIONES'
            THEN DATEDIFF(LEAST(si.fechaFin, '${fin}', tr_inc.fechaHasta),
              GREATEST(si.fechaInicio, '${ini}', tr_inc.fechaDesde)) + 1 ELSE 0 END) AS totalVacaciones

          FROM SolicitudesIncidencias si
          JOIN CatTipoMovimiento ctm
            ON si.idTipoMovimiento = ctm.idTipoMovimiento

          INNER JOIN (${tramos}) tr_inc
            ON tr_inc.idEmpleado = si.idEmpleado
            AND GREATEST(si.fechaInicio, tr_inc.fechaDesde)
              <= LEAST(si.fechaFin, tr_inc.fechaHasta)

          WHERE si.fechaInicio <= '${fin}'
            AND si.fechaFin >= '${ini}'
            AND GREATEST(si.fechaInicio, '${ini}')
              <= LEAST(si.fechaFin, '${fin}')

          GROUP BY si.idEmpleado, tr_inc.orden
        ) inc_tot ON e.idEmpleado = inc_tot.idEmpleado
          AND inc_tot.orden = tr.orden

        GROUP BY e.idEmpleado, tr.orden
        ORDER BY e.idEmpleado, tr.orden
    `;

  // Las fechas ya fueron validadas y no hay parametros '?', por eso se usa raw.
  return Prisma.raw(sqlText) as unknown as Prisma.Sql;
}

export function executeMademaPrenominaQuery(
  prisma: { $queryRaw: <T = any>(query: Prisma.Sql) => Promise<T> },
  params: PrenominaQueryParams,
): Promise<Record<string, any>[]> {
  const query = buildMademaPrenominaSql(params);
  return prisma.$queryRaw<Record<string, any>[]>(query);
}