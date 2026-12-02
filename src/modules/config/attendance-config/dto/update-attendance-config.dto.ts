import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsBoolean,
    IsInt,
    IsNotEmptyObject,
    IsNumber,
    IsObject,
    IsOptional,
    Max,
    Min,
    ValidateNested,
} from 'class-validator';

export class ToleranciaDto {
    @ApiProperty({ example: 15, description: 'Minutos de tolerancia antes de retardo' })
    @IsInt()
    @Min(0)
    minutosToleranciaEntrada: number;

    @ApiProperty({ example: 60, description: 'Minutos límite antes de marcar falta' })
    @IsInt()
    @Min(0)
    minutosLimiteRetardo: number;

    @ApiProperty({ example: 3, description: 'Retardos acumulados equivalentes a una falta' })
    @IsInt()
    @Min(1)
    acumulacionRetardosParaFalta: number;
}

export class ComidaDto {
    @ApiProperty({ example: 60, description: 'Duración asignada de comida en minutos' })
    @IsInt()
    @Min(0)
    tiempoComidaMinutos: number;

    @ApiProperty({ example: 5, description: 'Tolerancia de retorno de comida en minutos' })
    @IsInt()
    @Min(0)
    toleranciaComidaMinutos: number;

    @ApiProperty({ example: true, description: 'Checada obligatoria de salida/entrada de comida' })
    @IsBoolean()
    obligatorioChecarComida: boolean;
}

export class SalidasDto {
    @ApiProperty({ example: 5, description: 'Tolerancia en minutos para salida anticipada' })
    @IsInt()
    @Min(0)
    toleranciaSalidaAnticipadaMinutos: number;
}

export class HorasExtraDto {
    @ApiProperty({ example: 30, description: 'Minutos mínimos después de jornada para computar tiempo extra' })
    @IsInt()
    @Min(0)
    minutosMinimosParaHoraExtra: number;

    @ApiProperty({ example: true, description: 'Requiere visto bueno previo para nómina' })
    @IsBoolean()
    requiereAprobacion: boolean;
}

export class MovilDto {
    @ApiProperty({ example: false, description: 'Permite checar fuera de geocerca con justificación' })
    @IsBoolean()
    permitirFueraGeocercaConJustificacion: boolean;

    @ApiProperty({ example: true, description: 'Exige selfie obligatoria al checar en la app' })
    @IsBoolean()
    selfieObligatoria: boolean;
}

export class AntirreboteDto {
    @ApiProperty({
        example: 120,
        description:
            'Segundos en los que un marcaje de proveedor (biométrico, NFC, IVR) se ignora sin importar el tipo',
    })
    @IsInt()
    @Min(0)
    ventanaProveedorSegundos: number;

    @ApiProperty({
        example: 60,
        description:
            'Segundos en los que un doble toque del mismo tipo se ignora en la app móvil y la captura manual',
    })
    @IsInt()
    @Min(0)
    ventanaMismoTipoSegundos: number;
}

export class KioscoDto {
    @ApiProperty({
        example: 300,
        description:
            'Segundos en los que una checada de kiosco y otra de distinto canal, mismo empleado y tipo, se aceptan con DOBLE_CANAL',
    })
    @IsInt()
    @Min(0)
    ventanaDobleCanalSegundos: number;

    @ApiProperty({
        example: 300,
        description: 'Segundos de desfase de reloj que encienden DESFASE_RELOJ',
    })
    @IsInt()
    @Min(0)
    umbralDesfaseRelojSegundos: number;

    @ApiProperty({
        example: 24,
        description: 'Horas entre registro y recepción que encienden OFFLINE',
    })
    @IsInt()
    @Min(0)
    horasOfflineParaBandera: number;

    @ApiProperty({
        example: 0,
        description: 'Porcentaje de checadas de kiosco sin otra bandera que van a muestreo',
    })
    @IsInt()
    @Min(0)
    @Max(100)
    porcentajeMuestreo: number;

    @ApiProperty({
        example: 15,
        required: false,
        description: 'Minutos sin latido para marcar el kiosco sin conexión',
    })
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(10080)
    minutosSinLatidoParaOffline?: number;
}

export class UpdateAttendanceConfigDto {
    @ApiProperty({ type: ToleranciaDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => ToleranciaDto)
    tolerancia: ToleranciaDto;

    @ApiProperty({ type: ComidaDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => ComidaDto)
    comida: ComidaDto;

    @ApiProperty({ type: SalidasDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => SalidasDto)
    salidas: SalidasDto;

    @ApiProperty({ type: HorasExtraDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => HorasExtraDto)
    horasExtra: HorasExtraDto;

    @ApiProperty({ type: MovilDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => MovilDto)
    movil: MovilDto;

    @ApiProperty({ type: AntirreboteDto, required: false })
    @IsOptional()
    @ValidateNested()
    @Type(() => AntirreboteDto)
    antirebote?: AntirreboteDto;

    @ApiProperty({ type: KioscoDto, required: false })
    @IsOptional()
    @ValidateNested()
    @Type(() => KioscoDto)
    kiosco?: KioscoDto;

    @ApiProperty({ required: false, description: 'Se ignora aquí; la semana se guarda en PUT attendance-config/week' })
    @IsOptional()
    @IsObject()
    semana?: Record<string, unknown>;
}
