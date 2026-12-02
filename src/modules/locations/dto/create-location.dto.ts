import {
    IsNotEmpty,
    IsString,
    IsNumber,
    IsOptional,
    MaxLength,
    IsIn,
    IsArray,
    Matches
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateLocationDto {
    @ApiProperty({ example: 'SUCURSAL CENTRO' })
    @IsNotEmpty({ message: 'La descripción de la ubicación es obligatoria' })
    @IsString({ message: 'La descripción debe ser un texto válido' })
    @MaxLength(200, { message: 'La descripción no puede exceder los 200 caracteres' })
    descripcion: string;

    @ApiProperty({ example: 1 })
    @IsNotEmpty({ message: 'El tipo de ubicación es obligatorio' })
    @IsNumber({}, { message: 'El tipo de ubicación debe ser un número válido' })
    idTipoUbicacion: number;

    @ApiPropertyOptional({ example: 1, description: 'ID de la Unidad Operativa (Opcional)' })
    @IsOptional()
    @IsNumber({}, { message: 'La unidad operativa debe ser un número válido' })
    idUnidadOperativa?: number;

    @ApiProperty({ example: 1, description: '1 para verdadero, 0 para falso' })
    @IsNotEmpty({ message: 'Debes indicar si la ubicación es principal' })
    @IsNumber({}, { message: 'El indicador de ubicación principal debe ser numérico' })
    @IsIn([0, 1], { message: 'El indicador de ubicación principal debe ser 0 o 1' })
    esPrincipal: number;

    @ApiProperty({ example: '06000' })
    @IsNotEmpty({ message: 'El código postal es obligatorio' })
    @IsString({ message: 'El código postal debe ser un texto válido' })
    @MaxLength(5, { message: 'El código postal no puede exceder los 5 caracteres' })
    codigoPostal: string;

    @ApiProperty({ example: 'CIUDAD DE MÉXICO' })
    @IsNotEmpty({ message: 'El estado es obligatorio' })
    @IsString({ message: 'El estado debe ser un texto válido' })
    @MaxLength(150, { message: 'El estado no puede exceder los 150 caracteres' })
    estado: string;

    @ApiProperty({ example: 'CUAUHTÉMOC' })
    @IsNotEmpty({ message: 'El municipio o alcaldía es obligatorio' })
    @IsString({ message: 'El municipio o alcaldía debe ser un texto válido' })
    @MaxLength(150, { message: 'El municipio o alcaldía no puede exceder los 150 caracteres' })
    municipio: string;

    @ApiProperty({ example: 'AV. JUÁREZ' })
    @IsNotEmpty({ message: 'La calle es obligatoria' })
    @IsString({ message: 'La calle debe ser un texto válido' })
    @MaxLength(100, { message: 'La calle no puede exceder los 100 caracteres' })
    calle: string;

    @ApiProperty({ example: 'CENTRO' })
    @IsNotEmpty({ message: 'La colonia es obligatoria' })
    @IsString({ message: 'La colonia debe ser un texto válido' })
    @MaxLength(100, { message: 'La colonia no puede exceder los 100 caracteres' })
    colonia: string;

    @ApiProperty({ example: '12' })
    @IsNotEmpty({ message: 'El número exterior es obligatorio' })
    @IsString({ message: 'El número exterior debe ser un texto válido' })
    @MaxLength(50, { message: 'El número exterior debe tener un máximo de 50 caracteres' })
    noExt: string;

    @ApiProperty({ example: 'PISO 3', required: false })
    @IsOptional()
    @IsString({ message: 'El número interior debe ser un texto válido' })
    @MaxLength(50, { message: 'El número interior debe tener un máximo de 50 caracteres' })
    noInt?: string;

    @ApiProperty({ example: 'México' })
    @IsNotEmpty({ message: 'El país es obligatorio' })
    @IsString({ message: 'El país debe ser un texto válido' })
    @MaxLength(60, { message: 'El país no puede exceder los 60 caracteres' })
    pais: string;

    @ApiProperty({ example: 19.4326 })
    @IsNotEmpty({ message: 'La latitud es obligatoria' })
    @IsNumber({}, { message: 'La latitud debe ser un número válido' })
    latitud: number;

    @ApiProperty({ example: -99.1332 })
    @IsNotEmpty({ message: 'La longitud es obligatoria' })
    @IsNumber({}, { message: 'La longitud debe ser un número válido' })
    longitud: number;

    @ApiProperty({ example: 1, required: false })
    @IsOptional()
    @IsNumber({}, { message: 'El registro patronal debe ser un número válido' })
    idRegistroPatronal?: number;

    @ApiProperty({ example: 0, required: false, description: '1 para verdadero, 0 para falso' })
    @IsOptional()
    @IsNumber({}, { message: 'La zona fronteriza debe ser un valor numérico' })
    @IsIn([0, 1], { message: 'La zona fronteriza debe ser 0 o 1' })
    zonaFronteriza?: number;

    @ApiPropertyOptional({
        example: 'KIOSCO',
        enum: ['IVR', 'BIOMETRICO', 'APP_MOVIL', 'NFC', 'KIOSCO'],
        nullable: true,
        description: 'Mecanismo de marcaje de asistencia de la sucursal (null si no maneja asistencia)'
    })
    @IsOptional()
    @IsIn(['IVR', 'BIOMETRICO', 'APP_MOVIL', 'NFC', 'KIOSCO', null], {
        message: 'El tipo de asistencia seleccionado no es válido'
    })
    tipoAsistencia?: 'IVR' | 'BIOMETRICO' | 'APP_MOVIL' | 'NFC' | 'KIOSCO' | null;

    @ApiPropertyOptional({
        example: ['5512345678', '5598765432'],
        description: 'Lista de DIDs / Números telefónicos autorizados para marcar asistencia vía IVR',
        type: [String]
    })
    @IsOptional()
    @IsArray({ message: 'La lista de DIDs debe ser un arreglo' })
    @IsString({ each: true, message: 'Cada DID debe ser un texto válido' })
    @Matches(/^\+?[0-9]{10,15}$/, {
        each: true,
        message: 'Cada DID debe ser un número telefónico válido de entre 10 y 15 dígitos',
    })
    dids?: string[];

    @ApiPropertyOptional({
        example: ['Matutino 9 a 6', 'Velador 24x24'],
        description: 'Nombres de los horarios predefinidos asociados a esta sucursal',
        type: [String]
    })
    @IsOptional()
    @IsArray({ message: 'La lista de horarios debe ser un arreglo' })
    @IsString({ each: true, message: 'Cada horario debe ser un texto válido' })
    horarios?: string[];
}