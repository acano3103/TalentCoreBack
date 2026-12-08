import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { GetActiveUser } from 'src/modules/auth/decorators/active-user.decorator';
import { ActiveUserDto } from 'src/modules/auth/dto/active-user.dto';
import { DigitalFilesConfigService } from './digital-files-config.service';
import { UpdateDigitalFilesConfigDto } from './dto/update-digital-files-config.dto';

@ApiTags('Digital Files Config')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/digital-files-config')
export class DigitalFilesConfigController {
  constructor(
    private readonly digitalFilesConfigService: DigitalFilesConfigService,
  ) { }

  // Obtenemos la configuración de expedientes digitales
  @Get()
  @ApiOperation({ summary: 'Config data for digital files', description: 'Returns configuration data for digital files module by company' })
  @ApiResponse({ status: 200, description: 'Config data retrieved successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  getConfig(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
  ) {
    return this.digitalFilesConfigService.getConfiguracionExpedientesDigitales(user.idTenant, companyId);
  }

  // Actualizamos la configuración de expedientes digitales
  @Put()
  @ApiOperation({ summary: 'Update digital files configuration', description: 'Updates or creates the configuration payload for digital files module' })
  @ApiResponse({ status: 200, description: 'Configuration updated successfully' })
  @ApiResponse({ status: 400, description: 'Bad Request / Invalid Payload' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 500, description: 'Internal server error' })
  updateConfig(
    @GetActiveUser() user: ActiveUserDto,
    @Param('companyId', ParseIntPipe) companyId: number,
    @Body() dto: UpdateDigitalFilesConfigDto,
  ) {
    return this.digitalFilesConfigService.updateConfiguracionExpedientesDigitales(user.idTenant, companyId, dto);
  }
}