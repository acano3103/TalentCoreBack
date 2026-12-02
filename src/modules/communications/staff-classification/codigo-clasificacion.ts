export type CodigoTipoPersonal = 'OPERATIVO' | 'ADMINISTRATIVO' | 'DIRECTIVO';

function normalizarTexto(valor: string | null | undefined): string {
    return (valor ?? '')
        .trim()
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\p{M}/gu, '');
}

/**
 * La clasificación del puesto (CatTipoPuesto) es la fuente de verdad.
 * Evalúa la descripción normalizada y devuelve el código de tipo de personal equivalente.
 */
export function codigoTipoDeClasificacion(nombre: string | null): CodigoTipoPersonal | null {
    const normal = normalizarTexto(nombre);
    if (!normal) return null;

    if (
        normal.includes('DIRECTIVO') ||
        normal.includes('C-LEVEL') ||
        normal.includes('GERENCIAL') ||
        normal.includes('EJECUTIVO')
    ) {
        return 'DIRECTIVO';
    }

    if (
        normal.includes('ADMINISTRATIVO') ||
        normal.includes('ANALISTA') ||
        normal.includes('PROFESIONAL') ||
        normal.includes('ESPECIALISTA') ||
        normal.includes('JEFATURA') ||
        normal.includes('SUPERVISOR')
    ) {
        return 'ADMINISTRATIVO';
    }

    if (
        normal.includes('OPERATIVO') ||
        normal.includes('TECNICO') ||
        normal.includes('PASANTE') ||
        normal.includes('BECARIO')
    ) {
        return 'OPERATIVO';
    }

    return null;
}