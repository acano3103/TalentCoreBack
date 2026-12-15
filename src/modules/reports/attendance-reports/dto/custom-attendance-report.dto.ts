import { IsDateString, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CustomAttendanceReportQueryDto {
    @IsString()
    @IsNotEmpty()
    reportKey: string;

    @IsDateString()
    @IsNotEmpty()
    dateFrom: string;

    @IsDateString()
    @IsNotEmpty()
    dateTo: string;

    @IsOptional()
    @IsString()
    idSite?: string;

    @IsOptional()
    @IsString()
    idArea?: string;

    @IsOptional()
    @IsString()
    search?: string;
}