import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsBoolean,
    IsInt,
    IsNotEmptyObject,
    Max,
    Min,
    ValidateNested,
} from 'class-validator';

export class DigitalFilesReentryConfigDto {
    @ApiProperty({
        example: true,
        description:
            'Si es true, impide reingresar empleados no marcados como candidatos a recontratación; si es false, es solo informativo.',
    })
    @IsBoolean()
    enforceRehireCandidate: boolean;

    @ApiProperty({
        example: 6,
        description:
            'Meses mínimos requeridos desde la baja para poder recontratar al empleado (0 = sin límite).',
        minimum: 0,
        maximum: 120,
    })
    @Type(() => Number)
    @IsInt()
    @Min(0)
    @Max(120)
    minMonthsSinceTermination: number;
}

export class DigitalFilesOnboardingConfigDto {
    @ApiProperty({
        example: true,
        description:
            'Indica si se envía correo automático al nuevo empleado con la liga para subir su documentación.',
    })
    @IsBoolean()
    sendDocumentUploadEmail: boolean;
}

export class UpdateDigitalFilesConfigDto {
    @ApiProperty({ type: DigitalFilesReentryConfigDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => DigitalFilesReentryConfigDto)
    reentry: DigitalFilesReentryConfigDto;

    @ApiProperty({ type: DigitalFilesOnboardingConfigDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => DigitalFilesOnboardingConfigDto)
    onboarding: DigitalFilesOnboardingConfigDto;
}