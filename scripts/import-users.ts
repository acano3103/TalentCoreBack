import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import * as XLSX from 'xlsx';
import * as path from 'path';
import * as fs from 'fs';
import { UsersService } from 'src/modules/users/users.service';
import { PrismaService } from 'src/prisma/prisma.service';

const ID_TENANT = 1;
const ID_ROL_EMPLEADO = 6;
const DRY_RUN = false; // Cámbialo a false para ejecución real

// 1-based (1 = primera hoja, 2 = segunda hoja, 3 = tercera hoja) o nombre exacto (ej. 'CDMX', 'Foráneo')
const SHEET_SELECTOR: number | string = 3;

interface ExcelRow {
    Clave_TC?: string | number;
    Usuario?: string;
    Contraseña?: string;
    Contrasena?: string;
    [key: string]: unknown;
}

interface EmpleadoRecord {
    idEmpleado: number;
    numeroEmpleado: string | null;
    idUsuario: string | null;
    nombre: string | null;
    primerApellido: string | null;
    segundoApellido: string | null;
    correo: string | null;
    telefonoMovil: string | null;
}

interface CreatedReportRow {
    Hoja: string;
    Clave_TC: string;
    NombreExcel: string;
    MetodoMatch: string;
    IdEmpleado: number | string;
    UuidUsuario: string;
    NombreCompleto: string;
    Correo: string;
    Usuario: string;
    Contrasena: string;
    Estatus: string;
    FechaProceso: string;
}

interface FailedReportRow {
    Hoja: string;
    FilaExcel: number;
    Clave_TC: string;
    NombreExcel: string;
    IdEmpleado: number | string;
    NombreCompleto: string;
    Correo: string;
    Usuario: string;
    Contrasena: string;
    Motivo: string;
    FechaProceso: string;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isRowCompletelyEmpty(row: ExcelRow): boolean {
    return Object.values(row).every((value) => {
        if (value === null || value === undefined) return true;
        return String(value).trim() === '';
    });
}

function normalizeName(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function buildEmpleadoFullName(emp: Pick<EmpleadoRecord, 'nombre' | 'primerApellido' | 'segundoApellido'>): string {
    return [emp.nombre, emp.primerApellido, emp.segundoApellido]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function buildEmpleadoNameVariants(emp: Pick<EmpleadoRecord, 'nombre' | 'primerApellido' | 'segundoApellido'>): string[] {
    const nombre = (emp.nombre || '').trim();
    const apPat = (emp.primerApellido || '').trim();
    const apMat = (emp.segundoApellido || '').trim();

    const variants = [
        [nombre, apPat, apMat].filter(Boolean).join(' '),
        [apPat, apMat, nombre].filter(Boolean).join(' '),
        [nombre, apPat].filter(Boolean).join(' '),
        [apPat, nombre].filter(Boolean).join(' '),
    ];

    return Array.from(new Set(variants.map(normalizeName).filter(Boolean)));
}

function extractColumnCName(row: ExcelRow, sheet: XLSX.WorkSheet, rowIndexZeroBased: number): string {
    // 1. Intentar por nombres típicos de columna
    const candidates = [
        row['Nombre Trabajador'],
        row['Nombre_Trabajador'],
        row['Nombre Completo'],
        row['NombreCompleto'],
        row['Nombre'],
    ];
    for (const val of candidates) {
        if (val !== undefined && val !== null && String(val).trim() !== '') {
            return String(val).trim();
        }
    }

    // 2. Fallback directo a la columna C (fila de datos = rowIndexZeroBased + 2 en 1-based)
    const cellRef = `C${rowIndexZeroBased + 2}`;
    const cell = sheet[cellRef];
    if (cell && cell.v !== undefined && cell.v !== null) {
        return String(cell.v).trim();
    }

    return '';
}

function buildTimestamp(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function sanitizeFileSegment(value: string): string {
    return (
        value
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-zA-Z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '') || 'hoja'
    );
}

function resolveSheetName(sheetNames: string[], selector: number | string): string {
    if (typeof selector === 'number') {
        const idx = selector - 1;
        if (idx < 0 || idx >= sheetNames.length) {
            throw new Error(
                `Número de hoja inválido (${selector}). Hojas disponibles (${sheetNames.length}): ${sheetNames.join(', ')}`,
            );
        }
        return sheetNames[idx];
    }

    const trimmed = selector.trim();
    const exactMatch = sheetNames.find((name) => name === trimmed);
    if (exactMatch) return exactMatch;

    const caseInsensitiveMatch = sheetNames.find(
        (name) => name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (caseInsensitiveMatch) return caseInsensitiveMatch;

    throw new Error(
        `No se encontró la hoja "${selector}". Hojas disponibles: ${sheetNames.join(', ')}`,
    );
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
    const usersService = app.get(UsersService);

    const filePath = path.resolve(__dirname, '../Control de TC.xlsx');
    const outputDir = path.resolve(__dirname, '../output');
    fs.mkdirSync(outputDir, { recursive: true });

    const workbook = XLSX.readFile(filePath);
    const sheetName = resolveSheetName(workbook.SheetNames, SHEET_SELECTOR);
    const sheetIndex = workbook.SheetNames.indexOf(sheetName) + 1;
    const worksheet = workbook.Sheets[sheetName];

    const rows = XLSX.utils.sheet_to_json<ExcelRow>(worksheet, {
        defval: '',
    });

    // Cargar empleados del tenant una sola vez para resolver clave y fallback por nombre
    const allEmpleados = await prisma.empleados.findMany({
        where: { idTenant: ID_TENANT },
        select: {
            idEmpleado: true,
            numeroEmpleado: true,
            idUsuario: true,
            nombre: true,
            primerApellido: true,
            segundoApellido: true,
            correo: true,
            telefonoMovil: true,
        },
    });

    const empleadosByNumero = new Map<string, EmpleadoRecord[]>();
    const empleadosByNombre = new Map<string, EmpleadoRecord[]>();

    for (const emp of allEmpleados) {
        const numKey = (emp.numeroEmpleado || '').trim();
        if (numKey) {
            const list = empleadosByNumero.get(numKey) ?? [];
            list.push(emp);
            empleadosByNumero.set(numKey, list);
        }

        for (const variant of buildEmpleadoNameVariants(emp)) {
            const list = empleadosByNombre.get(variant) ?? [];
            if (!list.some((item) => item.idEmpleado === emp.idEmpleado)) {
                list.push(emp);
                empleadosByNombre.set(variant, list);
            }
        }
    }

    console.log(`\n📚 Hojas del libro: ${workbook.SheetNames.join(', ')}`);
    console.log(`📄 Hoja seleccionada: #${sheetIndex} "${sheetName}" — Filas encontradas: ${rows.length}`);
    console.log(`⚙️  Modo: ${DRY_RUN ? 'DRY RUN (no se escribirá en BD)' : 'PRODUCCIÓN'}\n`);

    const actorUser = { idTenant: ID_TENANT } as any;
    const nowIso = new Date().toISOString();

    const createdRows: CreatedReportRow[] = [];
    const failedRows: FailedReportRow[] = [];
    let filasVaciasIgnoradas = 0;
    let matchesPorClave = 0;
    let matchesPorNombre = 0;

    for (let i = 0; i < rows.length; i++) {
        const filaExcel = i + 2;
        const row = rows[i];

        if (isRowCompletelyEmpty(row)) {
            filasVaciasIgnoradas++;
            continue;
        }

        const numeroEmpleado = String(row.Clave_TC ?? '').trim();
        const nombreExcel = extractColumnCName(row, worksheet, i);
        const username = String(row.Usuario ?? '').trim();
        const password = String(row.Contraseña ?? row.Contrasena ?? '').trim();

        const faltantes: string[] = [];
        if (!username) faltantes.push('Usuario');
        if (!password) faltantes.push('Contraseña');
        if (!numeroEmpleado && !nombreExcel) faltantes.push('Clave_TC / Nombre (Col C)');

        if (faltantes.length > 0) {
            failedRows.push({
                Hoja: sheetName,
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado || 'VACÍO',
                NombreExcel: nombreExcel,
                IdEmpleado: '',
                NombreCompleto: '',
                Correo: '',
                Usuario: username,
                Contrasena: password,
                Motivo: `Falta ${faltantes.join(', ')} en el Excel`,
                FechaProceso: nowIso,
            });
            continue;
        }

        let empleado: EmpleadoRecord | null = null;
        let metodoMatch = '';

        // 1. Prioridad: Clave_TC
        if (numeroEmpleado) {
            const byNum = empleadosByNumero.get(numeroEmpleado) ?? [];
            if (byNum.length === 1) {
                empleado = byNum[0];
                metodoMatch = 'CLAVE_TC';
                matchesPorClave++;
            } else if (byNum.length > 1) {
                failedRows.push({
                    Hoja: sheetName,
                    FilaExcel: filaExcel,
                    Clave_TC: numeroEmpleado,
                    NombreExcel: nombreExcel,
                    IdEmpleado: '',
                    NombreCompleto: '',
                    Correo: '',
                    Usuario: username,
                    Contrasena: password,
                    Motivo: `Clave_TC duplicada en BD (${byNum.length} registros)`,
                    FechaProceso: nowIso,
                });
                continue;
            }
        }

        // 2. Fallback: Nombre completo (Columna C)
        if (!empleado && nombreExcel) {
            const normalizedExcelName = normalizeName(nombreExcel);
            const byName = empleadosByNombre.get(normalizedExcelName) ?? [];

            if (byName.length === 1) {
                empleado = byName[0];
                metodoMatch = 'NOMBRE_COL_C';
                matchesPorNombre++;
            } else if (byName.length > 1) {
                failedRows.push({
                    Hoja: sheetName,
                    FilaExcel: filaExcel,
                    Clave_TC: numeroEmpleado || 'VACÍO',
                    NombreExcel: nombreExcel,
                    IdEmpleado: '',
                    NombreCompleto: '',
                    Correo: '',
                    Usuario: username,
                    Contrasena: password,
                    Motivo: `Nombre ambiguo/homónimo en BD (${byName.length} coincidencias para "${nombreExcel}")`,
                    FechaProceso: nowIso,
                });
                continue;
            }
        }

        if (!empleado) {
            failedRows.push({
                Hoja: sheetName,
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado || 'VACÍO',
                NombreExcel: nombreExcel,
                IdEmpleado: '',
                NombreCompleto: '',
                Correo: '',
                Usuario: username,
                Contrasena: password,
                Motivo: numeroEmpleado
                    ? `Empleado no encontrado por Clave_TC (${numeroEmpleado}) ni por Nombre ("${nombreExcel}")`
                    : `Sin Clave_TC y no encontrado por Nombre ("${nombreExcel}")`,
                FechaProceso: nowIso,
            });
            continue;
        }

        const fullName = buildEmpleadoFullName(empleado);
        const email = (empleado.correo || '').trim();

        if (empleado.idUsuario) {
            failedRows.push({
                Hoja: sheetName,
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado || empleado.numeroEmpleado || 'VACÍO',
                NombreExcel: nombreExcel,
                IdEmpleado: empleado.idEmpleado,
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Motivo: `El empleado ya tiene usuario asignado (idUsuario=${empleado.idUsuario})`,
                FechaProceso: nowIso,
            });
            continue;
        }

        const dto = {
            username,
            password,
            first_name: (empleado.nombre || '').trim(),
            last_name: [empleado.primerApellido, empleado.segundoApellido]
                .filter(Boolean)
                .join(' ')
                .trim(),
            email,
            phone: empleado.telefonoMovil ? String(empleado.telefonoMovil).trim() : '',
            idRol: ID_ROL_EMPLEADO,
            idEmpleado: empleado.idEmpleado,
            is_superuser: 0,
            is_staff: 0,
            is_active: 1,
            accesos: [],
        };

        if (DRY_RUN) {
            createdRows.push({
                Hoja: sheetName,
                Clave_TC: numeroEmpleado || empleado.numeroEmpleado || '',
                NombreExcel: nombreExcel,
                MetodoMatch: metodoMatch,
                IdEmpleado: empleado.idEmpleado,
                UuidUsuario: 'DRY_RUN',
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Estatus: 'DRY_RUN_VALIDO',
                FechaProceso: nowIso,
            });
            continue;
        }

        try {
            const createdUser = await usersService.create(actorUser, dto as any);
            createdRows.push({
                Hoja: sheetName,
                Clave_TC: numeroEmpleado || empleado.numeroEmpleado || '',
                NombreExcel: nombreExcel,
                MetodoMatch: metodoMatch,
                IdEmpleado: empleado.idEmpleado,
                UuidUsuario: createdUser?.uuid ?? '',
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Estatus: 'CREADO_Y_NOTIFICADO',
                FechaProceso: nowIso,
            });
            console.log(
                `✅ [${sheetName}] Fila ${filaExcel} (${metodoMatch}) — Creado: ${username} (Empleado ID ${empleado.idEmpleado})`,
            );
            await delay(150);
        } catch (err) {
            const motivo = err instanceof Error ? err.message : String(err);
            failedRows.push({
                Hoja: sheetName,
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado || empleado.numeroEmpleado || '',
                NombreExcel: nombreExcel,
                IdEmpleado: empleado.idEmpleado,
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Motivo: motivo,
                FechaProceso: nowIso,
            });
            console.error(`❌ [${sheetName}] Fila ${filaExcel} (${numeroEmpleado || nombreExcel}): ${motivo}`);
        }
    }

    const timestamp = buildTimestamp();
    const safeSheet = sanitizeFileSegment(sheetName);
    const createdFilePath = path.join(outputDir, `usuarios_creados_${safeSheet}_${timestamp}.xlsx`);
    const failedFilePath = path.join(outputDir, `usuarios_no_creados_${safeSheet}_${timestamp}.xlsx`);

    writeExcelReport<CreatedReportRow>(createdFilePath, 'Usuarios Creados', createdRows, [
        'Hoja',
        'Clave_TC',
        'NombreExcel',
        'MetodoMatch',
        'IdEmpleado',
        'UuidUsuario',
        'NombreCompleto',
        'Correo',
        'Usuario',
        'Contrasena',
        'Estatus',
        'FechaProceso',
    ]);

    writeExcelReport<FailedReportRow>(failedFilePath, 'No Creados', failedRows, [
        'Hoja',
        'FilaExcel',
        'Clave_TC',
        'NombreExcel',
        'IdEmpleado',
        'NombreCompleto',
        'Correo',
        'Usuario',
        'Contrasena',
        'Motivo',
        'FechaProceso',
    ]);

    console.log('\n================ RESUMEN ================');
    console.log(`📄 Hoja:                   #${sheetIndex} "${sheetName}"`);
    console.log(`🔑 Match por Clave_TC:     ${matchesPorClave}`);
    console.log(`👤 Match por Nombre (Col C): ${matchesPorNombre}`);
    console.log(`✅ Creados:                ${createdRows.length} -> ${createdFilePath}`);
    console.log(`❌ No creados:             ${failedRows.length} -> ${failedFilePath}`);
    console.log(`⏭️  Filas vacías ignoradas: ${filasVaciasIgnoradas}`);

    await app.close();
}

bootstrap().catch((err) => {
    console.error('Error fatal en el script:', err);
    process.exit(1);
});