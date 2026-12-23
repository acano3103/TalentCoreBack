import { Module } from '@nestjs/common';
import { WorkShiftsService } from './work-shifts.service';
import { WorkShiftsController } from './work-shifts.controller';
import { AttendanceTrackingConfigModule } from '../config/attendance-config/attendance-config.module';
import { AttendanceEngineModule } from '../attendance/engine/attendance-engine.module';
import { WorkShiftValidationService } from './work-shift-validation.service';

@Module({
  imports: [AttendanceTrackingConfigModule, AttendanceEngineModule],
  controllers: [WorkShiftsController],
  providers: [WorkShiftsService, WorkShiftValidationService],
})
export class WorkShiftsModule {}
