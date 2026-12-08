import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
    IsBoolean,
    IsDateString,
    IsNotEmpty,
    IsOptional,
} from 'class-validator';

export class ProcessReEntryDto {
    @ApiProperty({
        example: '2026-12-08',
        description: 'Nueva fecha de ingreso/reingreso del colaborador (YYYY-MM-DD)',
    })
    @IsNotEmpty({ message: 'La fecha de reingreso es obligatoria.' })
    @IsDateString(
        {},
        { message: 'La fecha de reingreso debe tener formato válido (YYYY-MM-DD).' },
    )
    fechaIngreso: string;

    @ApiPropertyOptional({
        example: true,
        description: 'Confirmación manual requerida cuando el empleado inactivo no tiene un proceso de baja previo registrado.',
    })
    @IsOptional()
    @Transform(({ value }) => {
        if (value === 'true' || value === true) return true;
        if (value === 'false' || value === false) return false;
        return value;
    })
    @IsBoolean()
    confirmManualDecision?: boolean;
}