import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import * as XLSX from 'xlsx';
import * as path from 'path';
import * as fs from 'fs';
import { PrismaService } from '../src/prisma/prisma.service';

const ID_TENANT = 1;
const DRY_RUN = false; // Cámbialo a false para ejecución real
const EXCEL_FILENAME = 'Ubicaciones_Asistencia.xlsx';

type TipoAsistenciaEnum = 'IVR' | 'BIOMETRICO' | 'APP_MOVIL' | 'NFC' | 'KIOSCO';

interface UpdatedReportRow {
    FilaExcel: number;
    NombreExcel: string;
    IdSite: number;
    DescripcionBD: string;
    TipoAsistenciaAnterior: string;
    TipoAsistenciaNuevo: TipoAsistenciaEnum;
    Estatus: string;
    FechaProceso: string;
}

interface SkippedReportRow {
    FilaExcel: number;
    NombreExcel: string;
    TipoAsistenciaExcel: string;
    IdSite: number | string;
    TipoAsistenciaActualBD: string;
    Categoria: 'YA_TENIA_TIPO' | 'NO_ENCONTRADA' | 'DUPLICADA' | 'VALOR_INVALIDO_O_NA';
    Motivo: string;
    FechaProceso: string;
}

const VALID_ENUMS = new Set<TipoAsistenciaEnum>([
    'IVR',
    'BIOMETRICO',
    'APP_MOVIL',
    'NFC',
    'KIOSCO',
]);

function normalizeText(value: unknown): string {
    return String(value ?? '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function mapTipoAsistencia(rawValue: unknown): {
    value: TipoAsistenciaEnum | null;
    isNA: boolean;
    rawNormalized: string;
} {
    const normalized = normalizeText(rawValue);

    if (!normalized || normalized === 'na' || normalized === 'n/a' || normalized === 'no definido') {
        return { value: null, isNA: true, rawNormalized: normalized };
    }

    const map: Record<string, TipoAsistenciaEnum> = {
        ibr: 'IVR',
        ivr: 'IVR',
        biometrico: 'BIOMETRICO',
        'app movil': 'APP_MOVIL',
        appmovil: 'APP_MOVIL',
        app: 'APP_MOVIL',
        nfc: 'NFC',
        kiosco: 'KIOSCO',
        quiosco: 'KIOSCO',
    };

    const mapped = map[normalized] ?? null;
    if (mapped && VALID_ENUMS.has(mapped)) {
        return { value: mapped, isNA: false, rawNormalized: normalized };
    }

    return { value: null, isNA: false, rawNormalized: normalized };
}

function buildTimestamp(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function writeExcelReport<T extends Record<string, any>>(
    filePath: string,
    sheetName: string,
    rows: T[],
    headers: (keyof T)[],
): void {
    const data =
        rows.length > 0
            ? rows
            : [
                headers.reduce((acc, key) => {
                    acc[key] = '' as T[keyof T];
                    return acc;
                }, {} as T),
            ];

    const worksheet = XLSX.utils.json_to_sheet(data, { header: headers as string[] });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
    XLSX.writeFile(workbook, filePath);
}

async function bootstrap() {
    const app = await NestFactory.createApplicationContext(AppModule, {
        logger: ['error', 'warn', 'log'],
    });

    const prisma = app.get(PrismaService);

    const filePath = path.resolve(__dirname, `../${EXCEL_FILENAME}`);
    const outputDir = path.resolve(__dirname, '../output');
    fs.mkdirSync(outputDir, { recursive: true });

    const workbook = XLSX.readFile(filePath);
    const sheetName = workbook.SheetNames[0];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
        header: 1,
        defval: '',
    });

    // Omitir fila 1 (encabezados)
    const dataRows = matrix.slice(1);
    const nowIso = new Date().toISOString();

    // Cargar sites del tenant una sola vez para comparar por Descripcion normalizada
    const sites = await prisma.catSites.findMany({
        where: { idTenant: ID_TENANT },
        select: {
            idSite: true,
            Descripcion: true,
            TipoAsistencia: true,
            Activo: true,
        },
    });

    const sitesByName = new Map<string, typeof sites>();
    for (const site of sites) {
        const key = normalizeText(site.Descripcion);
        if (!key) continue;
        const list = sitesByName.get(key) ?? [];
        list.push(site);
        sitesByName.set(key, list);
    }

    const updatedRows: UpdatedReportRow[] = [];
    const skippedRows: SkippedReportRow[] = [];
    const processedSiteIds = new Set<number>();

    let filasVacias = 0;
    let encontradasEnBD = 0;
    let yaTeniaTipo = 0;
    let noEncontradas = 0;
    let duplicadas = 0;
    let ignoradasPorNAoInvalido = 0;

    console.log(`\n📄 Filas de datos en "${sheetName}": ${dataRows.length}`);
    console.log(`⚙️  Modo: ${DRY_RUN ? 'DRY RUN (no se escribirá en BD)' : 'PRODUCCIÓN'}\n`);

    for (let i = 0; i < dataRows.length; i++) {
        const filaExcel = i + 2;
        const row = dataRows[i] ?? [];

        const nombreRaw = String(row[0] ?? '').trim(); // Columna A
        const tipoRaw = String(row[15] ?? '').trim(); // Columna P

        if (!nombreRaw && !tipoRaw) {
            filasVacias++;
            continue;
        }

        const nombreKey = normalizeText(nombreRaw);
        const matches = nombreKey ? sitesByName.get(nombreKey) ?? [] : [];

        if (matches.length === 0) {
            noEncontradas++;
            skippedRows.push({
                FilaExcel: filaExcel,
                NombreExcel: nombreRaw || 'VACÍO',
                TipoAsistenciaExcel: tipoRaw,
                IdSite: '',
                TipoAsistenciaActualBD: '',
                Categoria: 'NO_ENCONTRADA',
                Motivo: 'No se encontró ninguna ubicación en CatSites con esa descripción para el tenant',
                FechaProceso: nowIso,
            });
            continue;
        }

        encontradasEnBD++;

        const mapped = mapTipoAsistencia(tipoRaw);
        if (!mapped.value) {
            ignoradasPorNAoInvalido++;
            skippedRows.push({
                FilaExcel: filaExcel,
                NombreExcel: nombreRaw,
                TipoAsistenciaExcel: tipoRaw,
                IdSite: matches.map((m) => m.idSite).join(','),
                TipoAsistenciaActualBD: matches.map((m) => m.TipoAsistencia ?? 'NULL').join(','),
                Categoria: 'VALOR_INVALIDO_O_NA',
                Motivo: mapped.isNA
                    ? 'Valor NA / vacío en columna P (no definido)'
                    : `Valor no mapeable en columna P: "${tipoRaw}"`,
                FechaProceso: nowIso,
            });
            continue;
        }

        if (matches.length > 1) {
            duplicadas++;
        }

        for (const site of matches) {
            if (processedSiteIds.has(site.idSite)) {
                continue;
            }
            processedSiteIds.add(site.idSite);

            // Si ya tiene TipoAsistencia asignado, no se modifica
            if (site.TipoAsistencia) {
                yaTeniaTipo++;
                skippedRows.push({
                    FilaExcel: filaExcel,
                    NombreExcel: nombreRaw,
                    TipoAsistenciaExcel: tipoRaw,
                    IdSite: site.idSite,
                    TipoAsistenciaActualBD: site.TipoAsistencia,
                    Categoria: 'YA_TENIA_TIPO',
                    Motivo: `La ubicación ya tiene TipoAsistencia=${site.TipoAsistencia}; no se modificó`,
                    FechaProceso: nowIso,
                });
                continue;
            }

            if (DRY_RUN) {
                updatedRows.push({
                    FilaExcel: filaExcel,
                    NombreExcel: nombreRaw,
                    IdSite: site.idSite,
                    DescripcionBD: site.Descripcion ?? '',
                    TipoAsistenciaAnterior: 'NULL',
                    TipoAsistenciaNuevo: mapped.value,
                    Estatus: matches.length > 1 ? 'DRY_RUN_DUPLICADO_POR_ACTUALIZAR' : 'DRY_RUN_POR_ACTUALIZAR',
                    FechaProceso: nowIso,
                });
                continue;
            }

            try {
                await prisma.catSites.update({
                    where: { idSite: site.idSite },
                    data: { TipoAsistencia: mapped.value },
                });

                site.TipoAsistencia = mapped.value;

                updatedRows.push({
                    FilaExcel: filaExcel,
                    NombreExcel: nombreRaw,
                    IdSite: site.idSite,
                    DescripcionBD: site.Descripcion ?? '',
                    TipoAsistenciaAnterior: 'NULL',
                    TipoAsistenciaNuevo: mapped.value,
                    Estatus: matches.length > 1 ? 'ACTUALIZADO_DUPLICADO' : 'ACTUALIZADO',
                    FechaProceso: nowIso,
                });
            } catch (err) {
                const motivo = err instanceof Error ? err.message : String(err);
                skippedRows.push({
                    FilaExcel: filaExcel,
                    NombreExcel: nombreRaw,
                    TipoAsistenciaExcel: tipoRaw,
                    IdSite: site.idSite,
                    TipoAsistenciaActualBD: 'NULL',
                    Categoria: 'VALOR_INVALIDO_O_NA',
                    Motivo: `Error al actualizar en BD: ${motivo}`,
                    FechaProceso: nowIso,
                });
            }
        }
    }

    const timestamp = buildTimestamp();
    const updatedFilePath = path.join(outputDir, `ubicaciones_actualizadas_${timestamp}.xlsx`);
    const skippedFilePath = path.join(outputDir, `ubicaciones_no_actualizadas_${timestamp}.xlsx`);

    writeExcelReport<UpdatedReportRow>(updatedFilePath, 'Actualizadas', updatedRows, [
        'FilaExcel',
        'NombreExcel',
        'IdSite',
        'DescripcionBD',
        'TipoAsistenciaAnterior',
        'TipoAsistenciaNuevo',
        'Estatus',
        'FechaProceso',
    ]);

    writeExcelReport<SkippedReportRow>(skippedFilePath, 'No Actualizadas', skippedRows, [
        'FilaExcel',
        'NombreExcel',
        'TipoAsistenciaExcel',
        'IdSite',
        'TipoAsistenciaActualBD',
        'Categoria',
        'Motivo',
        'FechaProceso',
    ]);

    console.log('\n================ RESUMEN ================');
    console.log(`🔎 Encontradas en BD (del Excel):  ${encontradasEnBD}`);
    console.log(`🔒 Ya tenían TipoAsistencia (intactas): ${yaTeniaTipo}`);
    console.log(`✅ ${DRY_RUN ? 'Por actualizar (DRY RUN)' : 'Actualizadas'}:      ${updatedRows.length} -> ${updatedFilePath}`);
    console.log(`❌ No actualizadas / omitidas:     ${skippedRows.length} -> ${skippedFilePath}`);
    console.log(`   - No encontradas en BD:         ${noEncontradas}`);
    console.log(`   - Duplicadas en BD:             ${duplicadas}`);
    console.log(`   - NA / vacías / inválidas:      ${ignoradasPorNAoInvalido}`);
    console.log(`⏭️  Filas vacías ignoradas:        ${filasVacias}`);

    await app.close();
}

bootstrap().catch((err) => {
    console.error('Error fatal en el script:', err);
    process.exit(1);
});