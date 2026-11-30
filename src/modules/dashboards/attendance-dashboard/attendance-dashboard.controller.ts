import { Controller, Get, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { GetActiveUser } from 'src/modules/auth/decorators/active-user.decorator';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import { AttendanceDashboardService } from './attendance-dashboard.service';
import { AttendanceDashboardQueryDto } from './dto/attendance-dashboard-query.dto';

@ApiTags('Attendance Dashboard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/attendance-dashboard')
export class AttendanceDashboardController {
  constructor(private readonly attendanceDashboardService: AttendanceDashboardService) { }

  @Get()
  @ApiOperation({ summary: 'Integral metrics for attendance dashboard', description: 'Returns attendance KPIs, operational status, incident types, channel distribution, hourly punch activity, recent punch movements, shift details and kiosk health' })
  @ApiResponse({ status: 200, description: 'Metrics calculated successfully' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 404, description: 'Company not found' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  getDashboardMetrics(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Query() query: AttendanceDashboardQueryDto,
  ) {
    return this.attendanceDashboardService.getMetrics(user, companyId, query);
  }
}