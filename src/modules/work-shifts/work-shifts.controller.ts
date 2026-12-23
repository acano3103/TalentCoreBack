import { Controller, DefaultValuePipe, Get, Param, ParseIntPipe, Patch, Query, UseGuards } from '@nestjs/common';
import { WorkShiftsService } from './work-shifts.service';
import { WorkShiftValidationService } from './work-shift-validation.service';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { GetActiveUser } from '../auth/decorators/active-user.decorator';
import { ActiveUserDto } from '../auth/dto/active-user.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@ApiTags('Work Shifts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/work-shifts')
export class WorkShiftsController {
  constructor(
    private readonly workShiftsService: WorkShiftsService,
    private readonly validationService: WorkShiftValidationService,
  ) { }

  // Regresa todos los turnos por dia paginados
  @Get()
  @ApiOperation({ summary: 'Get all work shifts', description: 'Returns the list of system work shifts for a company.' })
  @ApiResponse({ status: 200, description: 'List of work shifts successfully retrieved.' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  findAll(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
    @Query('startDate') startDate?: string,
    @Query('search') search?: string,
    @Query('idSite') idSite?: string,
    @Query('idUnidadOperativa') idUnidadOperativa?: string,
    @Query('idSiteAsistencia') idSiteAsistencia?: string,
    @Query('semaforo') semaforo?: string,
  ) {
    return this.workShiftsService.findAll(user, companyId, page, limit, startDate, search, idSite, idUnidadOperativa, idSiteAsistencia, semaforo,);
  }

  // Regresa todos los turnos por dia para el empleado logueado
  @Get('mine')
  @ApiOperation({ summary: 'Get my work shifts', description: 'Returns the current week work shift for the logged-in employee.' })
  @ApiResponse({ status: 200, description: 'Weekly work shift data for the logged-in employee.' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  findMine(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query('startDate') startDate?: string,
  ) {
    return this.workShiftsService.findMine(user, companyId, startDate);
  }

  // Jornadas con entrada y sin salida pendientes de validar
  @Get('validation/pending')
  @ApiOperation({ summary: 'Get work shifts pending validation', description: 'Returns past work shifts with clock-in and no clock-out, with the scheduled exit time.' })
  @ApiResponse({ status: 200, description: 'Pending work shifts retrieved.' })
  findPendingValidation(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(9), ParseIntPipe) limit: number,
    @Query('search') search?: string,
  ) {
    return this.validationService.findPending(user, companyId, Math.max(page, 1), Math.min(Math.max(limit, 1), 100), search);
  }

  // Cierra la jornada con la hora de salida del horario del colaborador
  @Patch('validation/:idJornada/close')
  @ApiOperation({ summary: 'Close a work shift with the scheduled exit time' })
  @ApiResponse({ status: 200, description: 'Work shift closed and recalculated.' })
  @ApiResponse({ status: 400, description: 'No schedule for that day or invalid shift.' })
  @ApiResponse({ status: 409, description: 'Work shift is no longer pending.' })
  closeWithSchedule(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('idJornada', ParseIntPipe) idJornada: number,
  ) {
    return this.validationService.closeWithSchedule(user, companyId, idJornada);
  }

  // Marca la jornada como falta completa
  @Patch('validation/:idJornada/absence')
  @ApiOperation({ summary: 'Mark a work shift as absence' })
  @ApiResponse({ status: 200, description: 'Work shift marked as absence.' })
  @ApiResponse({ status: 409, description: 'Work shift is no longer pending.' })
  markAbsence(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('idJornada', ParseIntPipe) idJornada: number,
  ) {
    return this.validationService.markAbsence(user, companyId, idJornada);
  }

  // Regresa el detalle de la jornada y los marcajes individuales del día para un empleado
  @Get(':employeeId/day-details')
  @ApiOperation({ summary: 'Get day work shift details and punches', description: 'Returns the shift summary and all individual punch logs (clock-in, clock-out) for a specific employee and date.', })
  @ApiQuery({ name: 'date', required: true, example: '2026-09-28', description: 'Date in YYYY-MM-DD format' })
  @ApiResponse({ status: 200, description: 'Detailed punches and shift summary for the given date.' })
  @ApiResponse({ status: 404, description: 'Employee not found.' })
  findDayDetails(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query('date') date: string,
  ) {
    return this.workShiftsService.findDayDetails(user, companyId, employeeId, date);
  }
}
