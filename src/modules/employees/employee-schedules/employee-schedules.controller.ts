import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { EmployeeSchedulesService } from './employee-schedules.service';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { GetActiveUser } from 'src/modules/auth/decorators/active-user.decorator';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import { SaveEmployeeCalendarDayDto } from './dto/save-employee-calendar-day.dto';
import { SaveBulkSchedulesPayload } from './interfaces/employee-schedules.interface';

@ApiTags('Employees Schedules')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/employees/schedules')
export class EmployeeSchedulesController {
  constructor(private readonly employeeSchedulesService: EmployeeSchedulesService) { }

  // Obtiene los horarios semanales y las excepciones de un mes, con paginación y filtros para el calendario de empleados.
  @Get('all')
  @ApiOperation({ summary: 'Get employees monthly schedules', description: 'Returns paginated employees with their weekly base schedules and custom monthly schedule overrides.' })
  @ApiResponse({ status: 200, description: 'Monthly schedules retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getEmployeesMonthlySchedules(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('month') month?: string,
    @Query('year') year?: string,
    @Query('search') search?: string,
    @Query('idSite') idSite?: string,
    @Query('idPuesto') idPuesto?: string,
    @Query('idArea') idArea?: string,
  ) {
    return this.employeeSchedulesService.findEmployeesMonthlySchedules(activeUser, companyId, { page: page ? Number(page) : 1, limit: limit ? Number(limit) : 25, month: month ? Number(month) : undefined, year: year ? Number(year) : undefined, search: search || '', idSite, idPuesto, idArea });
  }

  // Obtiene todos los empleados (sin paginar) que coinciden con múltiples filtros de puesto, área y ubicación.
  @Get('audience-preview')
  @ApiOperation({ summary: 'Preview employees matching bulk filters', description: 'Returns all active employees (unpaginated) matching unlimited arrays of position IDs, area IDs, and site IDs.' })
  @ApiQuery({ name: 'idPuesto', required: false, isArray: true, type: Number })
  @ApiQuery({ name: 'idArea', required: false, isArray: true, type: Number })
  @ApiQuery({ name: 'idSite', required: false, isArray: true, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiResponse({ status: 200, description: 'Filtered employees retrieved successfully' })
  @ApiResponse({ status: 400, description: 'Invalid filter IDs' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getFilteredEmployeesForBulkSchedule(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query('idPuesto') idPuesto?: string | string[],
    @Query('idArea') idArea?: string | string[],
    @Query('idSite') idSite?: string | string[],
    @Query('search') search?: string,
  ) {
    return this.employeeSchedulesService.findEmployeesByBulkFilters(activeUser, companyId, { idPuesto, idArea, idSite, search });
  }

  // Obtiene el historial de programaciones masivas creadas para la empresa.
  @Get('bulk')
  @ApiOperation({ summary: 'List bulk employee schedules', description: 'Returns bulk schedule batches created for the company.' })
  @ApiResponse({ status: 200, description: 'Bulk schedule batches retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getBulkSchedules(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
  ) {
    return this.employeeSchedulesService.findBulkSchedules(activeUser, companyId);
  }

  // Obtiene los horarios en forma de calendario de un empleado especifico
  @Get(':employeeId/:date')
  @ApiOperation({ summary: 'Get employee custom schedule for a specific date', description: 'Returns employees custom schedule for a specific date.on: ' })
  @ApiResponse({ status: 200, description: 'Custom schedule retrieved successfully' })
  @ApiResponse({ status: 404, description: 'Employee not found' })
  findCustomDay(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('date') date: string,
  ) {
    return this.employeeSchedulesService.findCustomDay(activeUser, companyId, employeeId, date);
  }

  // Crea una programación especifica en el calendario del empleado
  @Put(':employeeId/:date')
  @ApiOperation({ summary: 'Create or update employee custom schedule', description: 'Creates or replaces the custom schedule for a specific employee and date.' })
  @ApiResponse({ status: 200, description: 'Custom schedule saved successfully' })
  @ApiResponse({ status: 400, description: 'Invalid schedule data' })
  @ApiResponse({ status: 404, description: 'Employee not found' })
  saveCustomDay(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('date') date: string,
    @Body() dto: SaveEmployeeCalendarDayDto,
  ) {
    return this.employeeSchedulesService.saveCustomDay(activeUser, companyId, employeeId, date, dto);
  }

  // Elimina una programación masiva y todas las excepciones/turnos asociados a ese lote.
  @Delete('bulk/:batchId')
  @ApiOperation({ summary: 'Delete bulk employee schedule batch', description: 'Deletes a bulk schedule batch along with its associated employee calendar overrides and shift details.' })
  @ApiResponse({ status: 200, description: 'Bulk schedule batch deleted successfully' })
  @ApiResponse({ status: 404, description: 'Bulk schedule batch not found' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  deleteBulkSchedule(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('batchId', ParseIntPipe) batchId: number,
  ) {
    return this.employeeSchedulesService.deleteBulkSchedule(activeUser, companyId, batchId);
  }

  // Elimina una programación especifica en el calendario del empleado
  @Delete(':employeeId/:date')
  @ApiOperation({ summary: 'Delete employee custom schedule', description: 'Deletes a custom date override so the employee returns to the weekly schedule for that date.' })
  @ApiResponse({ status: 200, description: 'Custom schedule deleted successfully' })
  @ApiResponse({ status: 404, description: 'Custom schedule not found' })
  deleteCustomDay(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Param('date') date: string,
  ) {
    return this.employeeSchedulesService.deleteCustomDay(activeUser, companyId, employeeId, date);
  }

  // Recibe la configuración de programación masiva de horarios/excepciones.
  @Post('bulk')
  @ApiOperation({ summary: 'Save bulk employee schedules', description: 'Receives bulk schedule configuration and target employees for processing.' })
  @ApiResponse({ status: 201, description: 'Bulk schedule payload received successfully' })
  @ApiResponse({ status: 400, description: 'Invalid bulk schedule payload' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  createBulkSchedules(
    @GetActiveUser() activeUser: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Body() payload: SaveBulkSchedulesPayload,
  ) {
    return this.employeeSchedulesService.saveBulkSchedules(activeUser, companyId, payload);
  }
}