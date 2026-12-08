import { Transform, Type, plainToInstance } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsInt,
    IsNotEmpty,
    IsObject,
    IsOptional,
    IsString,
    Min,
    ValidateNested,
    IsBoolean
} from 'class-validator';
import { BadRequestException } from '@nestjs/common';

function parseJsonField(value: unknown): unknown {
    if (typeof value !== 'string') {
        return value;
    }

    try {
        return JSON.parse(value);
    } catch {
        throw new BadRequestException(
            'Uno de los campos JSON de la solicitud tiene un formato inválido.',
        );
    }
}

function parseBooleanField(value: unknown): boolean {
    if (value === true || value === 1) return true;
    if (value === false || value === 0 || value === undefined || value === null) {
        return false;
    }

    if (typeof value === 'string') {
        const limpio = value.trim().toLowerCase();
        if (limpio === '1' || limpio === 'true') return true;
        if (limpio === '0' || limpio === 'false' || limpio === '') return false;
    }

    return false;
}

export class StaffReductionFileMetadataDto {
    @IsString()
    @IsNotEmpty()
    campo!: string;

    @IsString()
    @IsNotEmpty()
    nombreArchivo!: string;

    @Type(() => Number)
    @IsInt()
    @Min(0)
    indice!: number;

    @IsString()
    tipo!: string;

    @Type(() => Number)
    @IsInt()
    @Min(0)
    tamano!: number;
}

export class BajaDocumentoGeneradoDto {
    @Type(() => Number)
    @IsInt()
    @Min(1)
    id!: number;

    @Type(() => Number)
    @IsInt()
    @Min(1)
    templateId!: number;

    @Type(() => Number)
    @IsInt()
    @Min(1)
    employeeId!: number;
}

export class CreateStaffReductionMovementDto {
    @Transform(({ value }) => Number(value))
    @IsInt()
    @Min(1)
    employeeId!: number;

    @IsString()
    @IsNotEmpty()
    causaBaja!: string;

    @IsString()
    @IsNotEmpty()
    motivo!: string;

    @IsOptional()
    @Transform(({ value, obj }) => {
        const raw =
            obj &&
                Object.prototype.hasOwnProperty.call(obj, 'esCandidatoRecontratacion')
                ? obj.esCandidatoRecontratacion
                : value;
        return parseBooleanField(raw);
    })
    @IsBoolean()
    esCandidatoRecontratacion?: boolean;

    @IsOptional()
    @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
    @IsString()
    comentarioRecontratacion?: string;

    @Transform(({ value }) => parseJsonField(value))
    @IsObject()
    bajaDatos!: Record<string, string>;

    @IsOptional()
    @Transform(({ value }) => {
        if (value === '' || value == null) return [];
        const parsed = parseJsonField(value);
        return Array.isArray(parsed)
            ? plainToInstance(StaffReductionFileMetadataDto, parsed)
            : parsed;
    })
    @IsArray()
    @ArrayMaxSize(20)
    @ValidateNested({ each: true })
    @Type(() => StaffReductionFileMetadataDto)
    archivosMetadata?: StaffReductionFileMetadataDto[];

    @IsOptional()
    @Transform(({ value }) => {
        if (value === '' || value == null) return {};
        const parsed = parseJsonField(value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return parsed;
        }
        return Object.fromEntries(
            Object.entries(parsed).map(([key, doc]) => [
                key,
                plainToInstance(BajaDocumentoGeneradoDto, doc),
            ]),
        );
    })
    @IsObject()
    bajaDocumentosGenerados?: Record<string, BajaDocumentoGeneradoDto>;
}