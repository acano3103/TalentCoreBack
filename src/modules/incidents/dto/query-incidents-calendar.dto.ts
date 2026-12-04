import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class QueryIncidentsCalendarDto {
    @ApiPropertyOptional({ example: 2026, description: 'Año del calendario (por defecto año actual)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(2000)
    @Max(2100)
    year?: number;

    @ApiPropertyOptional({ example: 12, description: 'Mes del calendario de 1 a 12 (por defecto mes actual)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(12)
    month?: number;

    @ApiPropertyOptional({ example: 5, description: 'ID del área (via CatPuestos.idArea)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    areaId?: number;

    @ApiPropertyOptional({ example: 12, description: 'ID de ubicación / site (Empleados.idSite)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    siteId?: number;

    @ApiPropertyOptional({ example: 'Veracruz', description: 'Estado de la República Mexicana (normalizado)' })
    @IsOptional()
    @IsString()
    state?: string;

    @ApiPropertyOptional({ example: 24, description: 'ID del puesto (Empleados.idPuesto)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    positionId?: number;

    @ApiPropertyOptional({ example: 105, description: 'ID del empleado (Empleados.idEmpleado)' })
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    employeeId?: number;
}