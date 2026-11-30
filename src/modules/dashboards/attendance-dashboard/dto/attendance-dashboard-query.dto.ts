import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class AttendanceDashboardQueryDto {
    @ApiPropertyOptional({ description: 'Fecha objetivo YYYY-MM-DD (por defecto: hoy)' })
    @IsOptional()
    @IsString()
    date?: string;

    @ApiPropertyOptional({ description: 'Fecha inicial para rangos/series YYYY-MM-DD' })
    @IsOptional()
    @IsString()
    desde?: string;

    @ApiPropertyOptional({ description: 'Fecha final para rangos/series YYYY-MM-DD' })
    @IsOptional()
    @IsString()
    hasta?: string;

    @ApiPropertyOptional({ description: 'Filtrar por ubicación (idSite)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    idSite?: number;

    @ApiPropertyOptional({ description: 'Filtrar por unidad operativa' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    idUnidadOperativa?: number;

    @ApiPropertyOptional({ description: 'Filtrar por área (del puesto del empleado)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    idArea?: number;

    @ApiPropertyOptional({
        description: 'Filtrar por estatus operativo o categoría de asistencia',
        enum: ['TODOS', 'EN_SERVICIO', 'CON_INCIDENCIA', 'VACACIONES', 'INCAPACIDAD', 'FUERA_DE_SERVICIO'],
    })
    @IsOptional()
    @IsString()
    @IsIn(['TODOS', 'EN_SERVICIO', 'CON_INCIDENCIA', 'VACACIONES', 'INCAPACIDAD', 'FUERA_DE_SERVICIO'])
    @MaxLength(30)
    estatusOperativo?:
        | 'TODOS'
        | 'EN_SERVICIO'
        | 'CON_INCIDENCIA'
        | 'VACACIONES'
        | 'INCAPACIDAD'
        | 'FUERA_DE_SERVICIO';
}