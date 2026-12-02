import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { DIAS_SEMANA, DiaSemanaClave } from '../interfaces/attendance-config.interface';

export class UpdateWeekConfigDto {
    @ApiProperty({ enum: DIAS_SEMANA, example: 'JUEVES', description: 'Día en que inicia la semana laboral de la empresa' })
    @IsIn(DIAS_SEMANA, { message: `El día de inicio debe ser: ${DIAS_SEMANA.join(', ')}` })
    diaInicio: DiaSemanaClave;
}
