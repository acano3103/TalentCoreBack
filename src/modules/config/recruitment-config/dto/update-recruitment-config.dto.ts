import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsNotEmptyObject, ValidateNested } from 'class-validator';

export class RequisitionsConfigDto {
    @ApiProperty({
        example: true,
        description: 'Restringe el salario mínimo/máximo de la requisición al tabulador del nivel salarial del puesto',
    })
    @IsBoolean()
    validateSalaryLevel: boolean;

    @ApiProperty({
        example: true,
        description: 'Exige disponibilidad de plazas libres (headcount) en la sede para crear la requisición',
    })
    @IsBoolean()
    validateHeadcount: boolean;
}

export class UpdateRecruitmentConfigDto {
    @ApiProperty({ type: RequisitionsConfigDto })
    @IsNotEmptyObject()
    @ValidateNested()
    @Type(() => RequisitionsConfigDto)
    requisitions: RequisitionsConfigDto;
}