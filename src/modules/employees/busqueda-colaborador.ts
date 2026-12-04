import { Prisma } from 'generated/prisma/client';

/**
 * Número exacto o parcial, y nombre completo en cualquier orden, sin acentos.
 * También conserva correo y puesto, que ya usaba el listado de contratados.
 */
export function condicionBusquedaColaborador(search: string): Prisma.Sql {
    const termino = search.trim();
    if (!termino) return Prisma.empty;
    const palabras = sinAcentos(termino).split(/\s+/).filter(Boolean).slice(0, 6);
    const patron = `%${escaparLike(termino)}%`;
    const nombre = nombreNormalizado();
    const porPalabra = palabras.map(
        (palabra) => Prisma.sql`${nombre} LIKE ${`%${escaparLike(palabra)}%`}`,
    );
    const frase = porPalabra.length ? Prisma.sql`(${Prisma.join(porPalabra, ' AND ')})` : Prisma.sql`1 = 0`;
    return Prisma.sql`AND (
        ep.numeroEmpleado LIKE ${patron}
        OR ep.correo LIKE ${patron}
        OR p.nombrePuesto LIKE ${patron}
        OR ${frase}
    )`;
}

function nombreNormalizado(): Prisma.Sql {
    return Prisma.sql`REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(CONCAT_WS(' ', ep.nombre, ep.primerApellido, ep.segundoApellido)), 'á', 'a'), 'é', 'e'), 'í', 'i'), 'ó', 'o'), 'ú', 'u'), 'ü', 'u')`;
}

export function sinAcentos(valor: string): string {
    return valor
        .replace(/[áàä]/gi, 'a')
        .replace(/[éèë]/gi, 'e')
        .replace(/[íìï]/gi, 'i')
        .replace(/[óòö]/gi, 'o')
        .replace(/[úùü]/gi, 'u')
        .toLowerCase();
}

function escaparLike(valor: string): string {
    return valor.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);
}

// Helper interno para resolver la condición SQL de estatus en Empleados
export function buildEmployeeStatusCondition(
    status?: string,
    activo?: string,
): Prisma.Sql {
    // Prioridad 1: si el usuario eligió explícitamente en el modal activo (`activo = 'true' | 'false'`)
    if (activo === 'true') return Prisma.sql`AND ep.activo = 1`;
    if (activo === 'false') return Prisma.sql`AND ep.activo = 0`;

    // Prioridad 2: filtro `status` de la vista ('active' | 'inactive' | 'all')
    if (status === 'inactive') return Prisma.sql`AND ep.activo = 0`;
    if (status === 'all') return Prisma.empty;
    return Prisma.sql`AND ep.activo = 1`;
}
