import { Module } from '@nestjs/common';
import { LogbookService } from './logbook.service';
import { LogbookController } from './logbook.controller';
import { ExcelExportModule } from 'src/common/services/excel-export.module';
import { GoogleMapsService } from 'src/common/services/google-maps/google-maps.service';

@Module({
  imports: [ExcelExportModule],
  controllers: [LogbookController],
  providers: [LogbookService, GoogleMapsService],
})
export class LogbookModule { }