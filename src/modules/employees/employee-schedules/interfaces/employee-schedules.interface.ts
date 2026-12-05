export interface BulkScheduleShiftInput {
    numeroTurno?: number;
    HoraEntrada: string;
    HoraSalida: string;
    Modalidad: string;
}

export interface BulkScheduleAudienceInput {
    mode?: 'include' | 'exclude';
    allCompany?: boolean;
    positionIds?: number[];
    areaIds?: number[];
    siteIds?: number[];
    manualEmployeeIds?: number[];
}

export interface SaveBulkSchedulesPayload {
    sourceMode?: 'holiday' | 'manual';
    date: string;
    holidayId?: string | null;
    tipoDia: 'DESCANSO' | 'LABORAL';
    turnos?: BulkScheduleShiftInput[];
    observaciones?: string | null;
    employeeIds?: number[];
    audience?: BulkScheduleAudienceInput;
}