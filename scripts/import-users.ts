import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import * as XLSX from 'xlsx';
import * as path from 'path';
import * as fs from 'fs';
import { UsersService } from 'src/modules/users/users.service';
import { PrismaService } from 'src/prisma/prisma.service';

const ID_TENANT = 1;
const ID_ROL_EMPLEADO = 6;
const DRY_RUN = true; // Cámbialo a false para ejecución real

interface ExcelRow {
    Clave_TC?: string | number;
    Usuario?: string;
    Contraseña?: string;
    Contrasena?: string;
    [key: string]: unknown;
}

interface CreatedReportRow {
    Clave_TC: string;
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
    FilaExcel: number;
    Clave_TC: string;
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
    const usersService = app.get(UsersService);

    const filePath = path.resolve(__dirname, '../Control de TC.xlsx');
    const outputDir = path.resolve(__dirname, '../output');
    fs.mkdirSync(outputDir, { recursive: true });

    const workbook = XLSX.readFile(filePath);
    const sheetName = workbook.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json<ExcelRow>(workbook.Sheets[sheetName], {
        defval: '',
    });

    console.log(`\n📄 Filas encontradas en "${sheetName}": ${rows.length}`);
    console.log(`⚙️  Modo: ${DRY_RUN ? 'DRY RUN (no se escribirá en BD)' : 'PRODUCCIÓN'}\n`);

    const actorUser = { idTenant: ID_TENANT } as any;
    const nowIso = new Date().toISOString();

    const createdRows: CreatedReportRow[] = [];
    const failedRows: FailedReportRow[] = [];
    let filasVaciasIgnoradas = 0;

    for (let i = 0; i < rows.length; i++) {
        const filaExcel = i + 2;
        const row = rows[i];

        // Ignorar filas separadoras completamente vacías
        if (isRowCompletelyEmpty(row)) {
            filasVaciasIgnoradas++;
            continue;
        }

        const numeroEmpleado = String(row.Clave_TC ?? '').trim();
        const username = String(row.Usuario ?? '').trim();
        const password = String(row.Contraseña ?? row.Contrasena ?? '').trim();

        const faltantes: string[] = [];
        if (!numeroEmpleado) faltantes.push('Clave_TC');
        if (!username) faltantes.push('Usuario');
        if (!password) faltantes.push('Contraseña');

        if (faltantes.length > 0) {
            failedRows.push({
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado || 'VACÍO',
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

        const empleado = await prisma.empleados.findFirst({
            where: {
                idTenant: ID_TENANT,
                numeroEmpleado,
            },
            select: {
                idEmpleado: true,
                idUsuario: true,
                nombre: true,
                primerApellido: true,
                segundoApellido: true,
                correo: true,
                telefonoMovil: true,
            },
        });

        const fullName = empleado
            ? [empleado.nombre, empleado.primerApellido, empleado.segundoApellido]
                .filter(Boolean)
                .join(' ')
                .trim()
            : '';
        const email = (empleado?.correo || '').trim();

        if (!empleado) {
            failedRows.push({
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado,
                IdEmpleado: '',
                NombreCompleto: '',
                Correo: '',
                Usuario: username,
                Contrasena: password,
                Motivo: `Empleado no encontrado en BD (numeroEmpleado=${numeroEmpleado})`,
                FechaProceso: nowIso,
            });
            continue;
        }

        if (empleado.idUsuario) {
            failedRows.push({
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado,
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
            phone: empleado.telefonoMovil ? String(empleado.telefonoMovil) : undefined,
            idRol: ID_ROL_EMPLEADO,
            idEmpleado: empleado.idEmpleado,
            is_superuser: 0,
            is_staff: 0,
            is_active: 1,
            accesos: [],
        };

        if (DRY_RUN) {
            createdRows.push({
                Clave_TC: numeroEmpleado,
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
                Clave_TC: numeroEmpleado,
                IdEmpleado: empleado.idEmpleado,
                UuidUsuario: createdUser?.uuid ?? '',
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Estatus: 'CREADO_Y_NOTIFICADO',
                FechaProceso: nowIso,
            });
            console.log(`✅ Fila ${filaExcel} — Creado: ${username} (Empleado ID ${empleado.idEmpleado})`);
            await delay(150);
        } catch (err) {
            const motivo = err instanceof Error ? err.message : String(err);
            failedRows.push({
                FilaExcel: filaExcel,
                Clave_TC: numeroEmpleado,
                IdEmpleado: empleado.idEmpleado,
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Motivo: motivo,
                FechaProceso: nowIso,
            });
            console.error(`❌ Fila ${filaExcel} (${numeroEmpleado}): ${motivo}`);
        }
    }

    const timestamp = buildTimestamp();
    const createdFilePath = path.join(outputDir, `usuarios_creados_${timestamp}.xlsx`);
    const failedFilePath = path.join(outputDir, `usuarios_no_creados_${timestamp}.xlsx`);

    writeExcelReport<CreatedReportRow>(createdFilePath, 'Usuarios Creados', createdRows, [
        'Clave_TC',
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
        'FilaExcel',
        'Clave_TC',
        'IdEmpleado',
        'NombreCompleto',
        'Correo',
        'Usuario',
        'Contrasena',
        'Motivo',
        'FechaProceso',
    ]);

    console.log('\n================ RESUMEN ================');
    console.log(`✅ Creados:                ${createdRows.length} -> ${createdFilePath}`);
    console.log(`❌ No creados:             ${failedRows.length} -> ${failedFilePath}`);
    console.log(`⏭️  Filas vacías ignoradas: ${filasVaciasIgnoradas}`);

    await app.close();
}

bootstrap().catch((err) => {
    console.error('Error fatal en el script:', err);
    process.exit(1);
});