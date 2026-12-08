import { Body, Controller, Get, Param, ParseIntPipe, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { GetActiveUser } from 'src/modules/auth/decorators/active-user.decorator';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import { RecruitmentConfigService } from './recruitment-config.service';
import { UpdateRecruitmentConfigDto } from './dto/update-recruitment-config.dto';

@ApiTags('Recruitment Config')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/recruitment-config')
export class RecruitmentConfigController {
  constructor(private readonly recruitmentConfigService: RecruitmentConfigService) { }

  // Obtenemos la configuración de reclutamiento
  @Get()
  @ApiOperation({ summary: 'Config data for recruitment', description: 'Returns configuration data for recruitment module by company' })
  @ApiResponse({ status: 200, description: 'Config data retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  getConfig(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
  ) {
    return this.recruitmentConfigService.getConfiguracionReclutamiento(user.idTenant, companyId);
  }

  // Actualizamos la configuración de reclutamiento
  @Put()
  @ApiOperation({ summary: 'Update recruitment configuration', description: 'Updates or creates the configuration payload for recruitment module' })
  @ApiResponse({ status: 200, description: 'Configuration updated successfully' })
  @ApiResponse({ status: 400, description: 'Bad Request / Invalid Payload' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  updateConfig(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Body() dto: UpdateRecruitmentConfigDto,
  ) {
    return this.recruitmentConfigService.updateConfiguracionReclutamiento(user.idTenant, companyId, dto);
  }
}