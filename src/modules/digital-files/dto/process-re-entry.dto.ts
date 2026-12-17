import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsDateString, IsOptional } from 'class-validator';

export class ProcessReEntryDto {
    @ApiProperty({
        description: 'Fecha de ingreso (alta) en formato YYYY-MM-DD',
        example: '2026-12-17',
    })
    @IsDateString({}, { message: 'La fecha de ingreso debe tener un formato de fecha válido (YYYY-MM-DD).' })
    fechaIngreso: string;

    @ApiPropertyOptional({
        description: 'Si es true, conserva la fecha de ingreso actual del empleado en lugar de sobrescribirla',
        example: false,
    })
    @IsOptional()
    @IsBoolean()
    keepCurrentHireDate?: boolean;

    @ApiPropertyOptional({
        description: 'Confirmación manual cuando el empleado no tiene proceso de baja registrado',
        example: true,
    })
    @IsOptional()
    @IsBoolean()
    confirmManualDecision?: boolean;
}