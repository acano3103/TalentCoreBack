import { Module } from '@nestjs/common';
import { DigitalFilesConfigService } from './digital-files-config.service';
import { DigitalFilesConfigController } from './digital-files-config.controller';

@Module({
  controllers: [DigitalFilesConfigController],
  providers: [DigitalFilesConfigService],
})
export class DigitalFilesConfigModule {}
