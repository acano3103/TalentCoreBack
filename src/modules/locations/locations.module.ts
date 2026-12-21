import { Module } from '@nestjs/common';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { ExcelExportModule } from 'src/common/services/excel-export.module';
import { GoogleMapsService } from 'src/common/services/google-maps/google-maps.service';

@Module({
  imports: [ExcelExportModule],
  controllers: [LocationsController],
  providers: [LocationsService, GoogleMapsService]
})
export class LocationsModule { }