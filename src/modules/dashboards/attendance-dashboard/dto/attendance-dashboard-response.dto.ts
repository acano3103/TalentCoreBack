export type EstatusOperativoJornada =
    | 'En servicio'
    | 'Vacaciones'
    | 'Incapacidad'
    | 'Fuera de servicio';

export type CategoriaAsistenciaJornada =
    | 'En tiempo'
    | 'Con incidencia'
    | 'Fuera de servicio';

export type TipoIncidenciaJornada =
    | 'Retardo'
    | 'Cierre automático / Sin marca'
    | 'Jornada incompleta'
    | 'Sin incidencia';

export interface AttendanceDashboardResponseDto {
    fechaConsulta: string;
    periodo: { desde: string; hasta: string };
    resumenKpis: {
        presentes: { total: number; esperados: number; porcentajeAsistencia: number };
        ausentes: { total: number; porcentajePlantilla: number };
        retardos: { total: number };
        jornadasAbiertas: { total: number };
        conIncidencia: { total: number };
        mayor48Hrs: { total: number };
        horasTrabajadasTotal: number;
        horasExtraTotal: number;
        excepciones: { total: number; pendientesValidacion: number };
    };
    estatusOperativo: {
        estatus: EstatusOperativoJornada;
        total: number;
    }[];
    incidenciasPorTipo: {
        tipo: TipoIncidenciaJornada;
        total: number;
    }[];
    distribucionCanales: {
        canal: string;
        label: string;
        total: number;
        porcentaje: number;
    }[];
    actividadPorHora: {
        hora: string; // "06:00", "07:00", etc.
        entradas: number;
        salidas: number;
        total: number;
    }[];
    ultimosMovimientos: {
        idRegistro: string;
        idEmpleado: number;
        nombreCompleto: string;
        numeroEmpleado: string | null;
        puesto: string;
        area: string;
        tipo: string;
        modalidadRegistro: string;
        canal: string;
        dispositivo: string | null;
        resultadoGeocerca: string;
        requiereRevision: boolean;
        estatusProcesamiento: string | null;
        fechaHora: string;
    }[];
    jornadasDetalle: {
        idJornada: number;
        idEmpleado: number;
        numeroEmpleado: string | null;
        nombreEmpleado: string;
        puesto: string;
        area: string;
        fecha: string;
        horasTrabajadas: number;
        horasExtraTotales: number;
        minutosRetardo: number;
        estatusJornada: string;
        categoriaAsistencia: CategoriaAsistenciaJornada;
        tipoIncidenciaJornada: TipoIncidenciaJornada;
        estatusOperativo: EstatusOperativoJornada;
        mayor48Hrs: boolean;
        revisada: boolean;
    }[];
    saludCanales: {
        kioscos: {
            total: number;
            enLinea: number;
            sinConexion: number;
        };
    };
    opciones: {
        areas: { idArea: number; nombre: string }[];
        ubicaciones: { idSite: number; nombre: string }[];
    };
}