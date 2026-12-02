import { Body, Controller, Get, Param, ParseIntPipe, Put, Query, UseGuards } from '@nestjs/common';
import { AttendanceTrackingConfigService } from './attendance-config.service';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { GetActiveUser } from 'src/modules/auth/decorators/active-user.decorator';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import { UpdateAttendanceConfigDto } from './dto/update-attendance-config.dto';
import { AssignDeviceSiteDto } from './dto/assign-device-site.dto';
import { UpdateWeekConfigDto } from './dto/update-week-config.dto';

@ApiTags('Attendance Config')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/attendance-config')
export class AttendanceTrackingConfigController {
  constructor(private readonly attendanceTrackingConfigService: AttendanceTrackingConfigService) { }

  @Get()
  @ApiOperation({ summary: 'Config data for attendance tracking', description: 'Returns config data for attendance tracking' })
  @ApiResponse({ status: 200, description: 'Config data retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  getDashboardMetrics(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
  ) {
    return this.attendanceTrackingConfigService.getConfiguracionAsistencia(user.idTenant, companyId);
  }

  @Get('devices')
  @ApiOperation({ summary: 'List attendance hardware devices', description: 'Retrieves all physical devices (BIOMETRICO, IVR, NFC) synced from Artemis for the tenant/company', })
  @ApiResponse({ status: 200, description: 'Devices retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  getDevices(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
  ) {
    return this.attendanceTrackingConfigService.getDispositivos(user.idTenant, companyId);
  }

  @Put()
  @ApiOperation({ summary: 'Update attendance tracking configuration', description: 'Updates or creates the configuration payload for attendance tracking' })
  @ApiResponse({ status: 200, description: 'Configuration updated successfully' })
  @ApiResponse({ status: 400, description: 'Bad Request / Invalid Payload' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  updateConfig(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Body() dto: UpdateAttendanceConfigDto,
  ) {
    return this.attendanceTrackingConfigService.updateConfiguracionAsistencia(user.idTenant, companyId, dto);
  }

  @Put('week')
  @ApiOperation({ summary: 'Update work week start day', description: 'Saves the day the work week starts for this company (used by work shifts)' })
  @ApiResponse({ status: 200, description: 'Work week updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid day' })
  @ApiResponse({ status: 404, description: 'Company not found' })
  updateWeek(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Body() dto: UpdateWeekConfigDto,
  ) {
    return this.attendanceTrackingConfigService.updateSemanaLaboral(user.idTenant, companyId, dto);
  }

  @Put('devices/:idDispositivo/site')
  @ApiOperation({ summary: 'Assign site to device', description: 'Assigns or unassigns a physical site (CatSites) to an attendance device', })
  @ApiResponse({ status: 200, description: 'Device site updated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid site ID' })
  @ApiResponse({ status: 404, description: 'Device not found' })
  assignSiteToDevice(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Param('idDispositivo', ParseIntPipe) idDispositivo: number,
    @Body() dto: AssignDeviceSiteDto,
  ) {
    return this.attendanceTrackingConfigService.assignDeviceSite(user.idTenant, companyId, idDispositivo, dto);
  }
}
