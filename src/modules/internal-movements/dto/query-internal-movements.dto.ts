import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
    IsEnum,
    IsInt,
    IsOptional,
    IsString,
    Min,
} from 'class-validator';
import { SolicitudesIncidencias_estatus } from 'generated/prisma/enums';

function emptyStringToUndefined(value: unknown): unknown {
    if (typeof value === 'string' && value.trim() === '') {
        return undefined;
    }
    return value;
}

export class QueryInternalMovementsDto {
    @ApiPropertyOptional({ default: 1, description: 'Número de página' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page?: number = 1;

    @ApiPropertyOptional({
        default: 10,
        description: 'Límite de registros por página',
    })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    limit?: number = 10;

    @ApiPropertyOptional({
        description: 'Término de búsqueda por nombre o código del trámite',
    })
    @IsOptional()
    @Transform(({ value }) => emptyStringToUndefined(value))
    @IsString()
    search?: string;

    @ApiPropertyOptional({
        description:
            'Filtrar por Estatus: PENDIENTE, APROBADA, RECHAZADA, CANCELADA',
        enum: SolicitudesIncidencias_estatus,
    })
    @IsOptional()
    @Transform(({ value }) => emptyStringToUndefined(value))
    @IsEnum(SolicitudesIncidencias_estatus, {
        message: 'El estatus debe ser un valor válido o estar vacío',
    })
    status?: SolicitudesIncidencias_estatus;

    @ApiPropertyOptional({ description: 'Filtrar por ID de ubicación (Site)' })
    @IsOptional()
    @Transform(({ value }) => emptyStringToUndefined(value))
    @Type(() => Number)
    @IsInt()
    @Min(1)
    siteId?: number;

    @ApiPropertyOptional({ description: 'Filtrar por ID de puesto' })
    @IsOptional()
    @Transform(({ value }) => emptyStringToUndefined(value))
    @Type(() => Number)
    @IsInt()
    @Min(1)
    positionId?: number;

    @ApiPropertyOptional({ description: 'Filtrar por ID de área (vía puesto)' })
    @IsOptional()
    @Transform(({ value }) => emptyStringToUndefined(value))
    @Type(() => Number)
    @IsInt()
    @Min(1)
    areaId?: number;

    @ApiPropertyOptional({ description: 'Filtrar por ID de tipo de movimiento' })
    @IsOptional()
    @Transform(({ value }) => emptyStringToUndefined(value))
    @Type(() => Number)
    @IsInt()
    @Min(1)
    tipoMovimientoId?: number;
}