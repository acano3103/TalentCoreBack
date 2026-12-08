import { Module } from '@nestjs/common';
import { DigitalFilesController } from './digital-files.controller';
import { DigitalFilesService } from './digital-files.service';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { NubariumService } from './services/nubarium.service';
import { RequiredDocumentsController } from './required-documents/required-documents.controller';
import { RequiredDocumentsService } from './required-documents/required-documents.service';
import { VencimientosDashboardService } from './due-dates-dashboard/vencimientos-dashboard.service';
import { VencimientosDashboardController } from './due-dates-dashboard/vencimientos-dashboard.controller';
import { MediaPathModule } from 'src/common/services/media-path.module';
import { EmployeesModule } from '../employees/employees.module';
import { DigitalFilesConfigService } from '../config/digital-files-config/digital-files-config.service';
@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: (config: ConfigService) => ({
        secret: config.get('JWT_SECRET'),
        signOptions: { algorithm: 'HS256' },
      }),
      inject: [ConfigService],
    }),
    MediaPathModule,
    EmployeesModule
  ],
  controllers: [VencimientosDashboardController, DigitalFilesController, RequiredDocumentsController],
  providers: [
    DigitalFilesService,
    NubariumService,
    RequiredDocumentsService,
    VencimientosDashboardService,
    DigitalFilesConfigService
  ],
  exports: [NubariumService]
})
export class DigitalFilesModule { }