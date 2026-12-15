import { Controller, Get, Post, Body, Patch, Param, Delete, UseGuards, ParseIntPipe, Query, Res, HttpStatus, Header } from '@nestjs/common';
import { AttendanceReportsService } from './attendance-reports.service';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { GetActiveUser } from 'src/modules/auth/decorators/active-user.decorator';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import { Response } from 'express';
import { DailyAttendanceReportFilterDto } from './dto/daily-attendance-report.dto';
import { ExcelExportService } from 'src/common/services/excel-export.service';
import { CustomAttendanceReportQueryDto } from './dto/custom-attendance-report.dto';

@ApiTags('Attendance Reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/attendance-reports')
export class AttendanceReportsController {
  constructor(
    private readonly attendanceReportsService: AttendanceReportsService,
    private readonly excelExportService: ExcelExportService,
  ) { }

  // Genera y descarga el archivo Excel del reporte de asistencia diaria
  @Get('daily-attendance/export-excel')
  @ApiOperation({ summary: 'Exportar asistencia diaria a Excel (.xlsx)', description: 'Genera y descarga el archivo Excel con todos los registros que cumplen los filtros indicados.', })
  @ApiParam({ name: 'companyId', type: Number, description: 'ID de la empresa' })
  @ApiResponse({ status: 200, description: 'Archivo binario Excel generado exitosamente.', })
  @ApiResponse({ status: 500, description: 'Error al generar el archivo Excel.' })
  async exportDailyAttendanceExcel(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query() filters: DailyAttendanceReportFilterDto,
    @Res() res: Response,
  ) {
    const buffer = await this.attendanceReportsService.exportDailyAttendanceExcel(user, companyId, filters);
    this.excelExportService.send(res, buffer, 'Reporte_Asistencia_Diaria');
  }

  // Genera y descarga el archivo Excel del reporte de retardos
  @Get('lateness/export-excel')
  @ApiOperation({ summary: 'Exportar retardos a Excel (.xlsx)', description: 'Genera y descarga el archivo Excel con todos los retardos que cumplen los filtros indicados.', })
  @ApiParam({ name: 'companyId', type: Number, description: 'ID de la empresa' })
  @ApiResponse({ status: 200, description: 'Archivo binario Excel generado exitosamente.', })
  @ApiResponse({ status: 500, description: 'Error al generar el archivo Excel.' })
  async exportLateness(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query() filters: DailyAttendanceReportFilterDto,
    @Res() res: Response,
  ) {
    const buffer = await this.attendanceReportsService.exportLatenessExcel(user, companyId, filters);
    this.excelExportService.send(res, buffer, 'Reporte_Retardos');
  }

  // Genera y descarga el archivo Excel del reporte de faltas
  @Get('absences/export-excel')
  @ApiOperation({ summary: 'Exportar faltas a Excel (.xlsx)', description: 'Genera y descarga el archivo Excel con todas las faltas que cumplen los filtros indicados.', })
  @ApiParam({ name: 'companyId', type: Number, description: 'ID de la empresa' })
  @ApiResponse({ status: 200, description: 'Archivo binario Excel generado exitosamente.', })
  @ApiResponse({ status: 500, description: 'Error al generar el archivo Excel.' })
  async exportAbsences(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query() filters: DailyAttendanceReportFilterDto,
    @Res() res: Response,
  ) {
    const buffer = await this.attendanceReportsService.exportAbsencesExcel(user, companyId, filters);
    this.excelExportService.send(res, buffer, 'Reporte_Faltas');
  }

  // Genera y descarga el archivo Excel del reporte de horas
  @Get('work-hours/export-excel')
  @ApiOperation({ summary: 'Exportar horas trabajadas a Excel (.xlsx)', description: 'Genera y descarga el archivo Excel con todas las horas trabajadas que cumplen los filtros indicados.', })
  @ApiParam({ name: 'companyId', type: Number, description: 'ID de la empresa' })
  @ApiResponse({ status: 200, description: 'Archivo binario Excel generado exitosamente.', })
  @ApiResponse({ status: 500, description: 'Error al generar el archivo Excel.' })
  async exportWorkHours(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query() filters: DailyAttendanceReportFilterDto,
    @Res() res: Response,
  ) {
    const buffer = await this.attendanceReportsService.exportWorkHoursExcel(user, companyId, filters);
    this.excelExportService.send(res, buffer, 'Reporte_Horas_Trabajadas');
  }

  // Genera y descarga el archivo Excel de un reporte personalizado por empresa
  @Get('custom/export-excel')
  @ApiOperation({ summary: 'Exportar reporte personalizado a Excel (.xlsx)', description: 'Valida que el reporte aplique a la empresa, ejecuta su estrategia y genera el archivo Excel.' })
  @ApiParam({ name: 'companyId', type: Number, description: 'ID de la empresa' })
  @ApiQuery({ name: 'reportKey', type: String, required: true, example: 'madema-prenomina' })
  @ApiQuery({ name: 'dateFrom', type: String, required: true, example: '2026-11-01' })
  @ApiQuery({ name: 'dateTo', type: String, required: true, example: '2026-11-30' })
  @ApiResponse({ status: 200, description: 'Archivo binario Excel generado exitosamente.' })
  @ApiResponse({ status: 400, description: 'Parámetros inválidos o faltantes.' })
  @ApiResponse({ status: 403, description: 'El reporte no está habilitado para la empresa.' })
  async exportCustomReportExcel(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query() query: CustomAttendanceReportQueryDto,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.attendanceReportsService.exportCustomReportExcel(user, companyId, query);
    this.excelExportService.send(res, buffer, filename);
  }
}