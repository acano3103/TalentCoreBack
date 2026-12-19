import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import * as XLSX from 'xlsx';
import * as path from 'path';
import * as fs from 'fs';
import { UsersService } from 'src/modules/users/users.service';
import { PrismaService } from 'src/prisma/prisma.service';

const ID_TENANT = 1;
const ID_ROL_EMPLEADO = 6;
const DRY_RUN = false; // Cámbialo a true para probar sin escribir

const SOURCE_CREATED_FILE = 'usuarios_creados_20261218_173255.xlsx';
const SOURCE_FAILED_FILE = 'usuarios_no_creados_20261218_173255.xlsx';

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
    FilaExcel: number | string;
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

function buildTimestamp(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function readSheet<T>(filePath: string): T[] {
    if (!fs.existsSync(filePath)) return [];
    const wb = XLSX.readFile(filePath);
    const sheet = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json<T>(sheet, { defval: '' });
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

function isPhoneError(motivo: string): boolean {
    const m = motivo.toLowerCase();
    return (
        m.includes('argument `phone` is missing') ||
        m.includes('argument phone is missing') ||
        m.includes('phone')
    );
}

async function bootstrap() {
    const app = await NestFactory.createApplicationContext(AppModule, {
        logger: ['error', 'warn', 'log'],
    });

    const prisma = app.get(PrismaService);
    const usersService = app.get(UsersService);

    const outputDir = path.resolve(__dirname, '../output');
    const prevCreatedPath = path.join(outputDir, SOURCE_CREATED_FILE);
    const prevFailedPath = path.join(outputDir, SOURCE_FAILED_FILE);

    const prevCreated = readSheet<CreatedReportRow>(prevCreatedPath);
    const prevFailed = readSheet<FailedReportRow>(prevFailedPath);

    const actorUser = { idTenant: ID_TENANT } as any;
    const nowIso = new Date().toISOString();

    const mergedCreatedMap = new Map<string, CreatedReportRow>();
    for (const row of prevCreated) {
        const key = `${String(row.Clave_TC).trim()}::${String(row.Usuario).trim()}`;
        mergedCreatedMap.set(key, row);
    }

    const remainingFailed: FailedReportRow[] = [];
    let reintentados = 0;
    let recuperados = 0;

    for (const row of prevFailed) {
        const motivo = String(row.Motivo ?? '');
        const numeroEmpleado = String(row.Clave_TC ?? '').trim();
        const username = String(row.Usuario ?? '').trim();
        const password = String(row.Contrasena ?? '').trim();

        // Solo reintentamos los que fallaron por teléfono (y que tengan datos mínimos)
        if (!isPhoneError(motivo) || !numeroEmpleado || !username || !password) {
            remainingFailed.push(row);
            continue;
        }

        reintentados++;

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

        if (!empleado) {
            remainingFailed.push({
                ...row,
                Motivo: `Empleado no encontrado en BD (numeroEmpleado=${numeroEmpleado})`,
                FechaProceso: nowIso,
            });
            continue;
        }

        if (empleado.idUsuario) {
            remainingFailed.push({
                ...row,
                IdEmpleado: empleado.idEmpleado,
                Motivo: `El empleado ya tiene usuario asignado (idUsuario=${empleado.idUsuario})`,
                FechaProceso: nowIso,
            });
            continue;
        }

        const fullName = [empleado.nombre, empleado.primerApellido, empleado.segundoApellido]
            .filter(Boolean)
            .join(' ')
            .trim();
        const email = (empleado.correo || row.Correo || '').trim();
        const cleanPhone = String(empleado.telefonoMovil ?? '')
            .replace(/\D/g, '')
            .slice(0, 10);

        const dto = {
            username,
            password,
            first_name: (empleado.nombre || '').trim(),
            last_name: [empleado.primerApellido, empleado.segundoApellido]
                .filter(Boolean)
                .join(' ')
                .trim(),
            email,
            phone: cleanPhone, // "" si no tiene teléfono
            idRol: ID_ROL_EMPLEADO,
            idEmpleado: empleado.idEmpleado,
            is_superuser: 0,
            is_staff: 0,
            is_active: 1,
            accesos: [],
        };

        if (DRY_RUN) {
            recuperados++;
            mergedCreatedMap.set(`${numeroEmpleado}::${username}`, {
                Clave_TC: numeroEmpleado,
                IdEmpleado: empleado.idEmpleado,
                UuidUsuario: 'DRY_RUN_RETRY',
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Estatus: 'DRY_RUN_RECUPERADO',
                FechaProceso: nowIso,
            });
            continue;
        }

        try {
            const createdUser = await usersService.create(actorUser, dto as any);
            recuperados++;
            mergedCreatedMap.set(`${numeroEmpleado}::${username}`, {
                Clave_TC: numeroEmpleado,
                IdEmpleado: empleado.idEmpleado,
                UuidUsuario: createdUser?.uuid ?? '',
                NombreCompleto: fullName,
                Correo: email,
                Usuario: username,
                Contrasena: password,
                Estatus: 'CREADO_EN_REINTENTO',
                FechaProceso: nowIso,
            });
            console.log(`✅ Recuperado: ${username} (Clave_TC ${numeroEmpleado})`);
            await delay(150);
        } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            remainingFailed.push({
                ...row,
                IdEmpleado: empleado.idEmpleado,
                NombreCompleto: fullName || row.NombreCompleto,
                Correo: email,
                Motivo: errMsg,
                FechaProceso: nowIso,
            });
            console.error(`❌ Falló de nuevo (${numeroEmpleado}): ${errMsg}`);
        }
    }

    const timestamp = buildTimestamp();
    const outCreatedPath = path.join(outputDir, `usuarios_creados_consolidado_${timestamp}.xlsx`);
    const outFailedPath = path.join(outputDir, `usuarios_no_creados_pendientes_${timestamp}.xlsx`);

    const finalCreated = Array.from(mergedCreatedMap.values());

    writeExcelReport<CreatedReportRow>(outCreatedPath, 'Usuarios Creados', finalCreated, [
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

    writeExcelReport<FailedReportRow>(outFailedPath, 'No Creados', remainingFailed, [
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

    console.log('\n================ RESUMEN REINTENTO ================');
    console.log(`🔁 Reintentados por teléfono: ${reintentados}`);
    console.log(`✅ Recuperados:              ${recuperados}`);
    console.log(`📄 Creados consolidados:     ${finalCreated.length} -> ${outCreatedPath}`);
    console.log(`❌ No creados pendientes:    ${remainingFailed.length} -> ${outFailedPath}`);

    await app.close();
}

bootstrap().catch((err) => {
    console.error('Error fatal en retry-failed-users:', err);
    process.exit(1);
});
