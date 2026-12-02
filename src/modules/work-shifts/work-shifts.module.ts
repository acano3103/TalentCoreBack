import { Module } from '@nestjs/common';
import { WorkShiftsService } from './work-shifts.service';
import { WorkShiftsController } from './work-shifts.controller';
import { AttendanceTrackingConfigModule } from '../config/attendance-config/attendance-config.module';

@Module({
  imports: [AttendanceTrackingConfigModule],
  controllers: [WorkShiftsController],
  providers: [WorkShiftsService],
})
export class WorkShiftsModule {}
