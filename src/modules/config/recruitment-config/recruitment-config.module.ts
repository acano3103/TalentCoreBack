import { Module } from '@nestjs/common';
import { RecruitmentConfigService } from './recruitment-config.service';
import { RecruitmentConfigController } from './recruitment-config.controller';

@Module({
  controllers: [RecruitmentConfigController],
  providers: [RecruitmentConfigService],
  exports: [RecruitmentConfigService]
})
export class RecruitmwntConfigModule { }
