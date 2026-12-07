import { Body, Controller, Get, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { GetActiveUser } from '../../auth/decorators/active-user.decorator';
import { ActiveUserDto } from '../../auth/dto/active-user.dto';
import { SWAGGER_AUTH_DESCRIPTION } from 'src/constants/docs.constants';
import { CourseLearningService } from './course-learning.service';
import { SubmitLessonProgressDto } from './dto/submit-lesson-progress.dto';
import { RegisterActivityDto } from './dto/register-activity.dto';

// Endpoints del empleado logueado: sus cursos Online Asíncrono asignados, tomarlos y guardar su avance
@ApiBearerAuth()
@ApiTags('My Courses')
@UseGuards(JwtAuthGuard)
@Controller('companies/:companyId/my-courses')
export class CourseLearningController {
    constructor(private readonly courseLearningService: CourseLearningService) { }

    // Endpoint para listar los cursos Online Asíncrono asignados al empleado logueado
    @Get()
    @ApiOperation({ summary: 'List the async courses assigned to the logged employee', description: SWAGGER_AUTH_DESCRIPTION })
    @ApiResponse({ status: 200, description: 'Assigned courses with progress' })
    @ApiResponse({ status: 404, description: 'The user has no employee in this company' })
    @ApiResponse({ status: 401, description: 'Unauthorized' })
    findMine(
        @Param('companyId', ParseIntPipe) companyId: number,
        @GetActiveUser() activeUser: ActiveUserDto,
    ) {
        return this.courseLearningService.findMyCourses(companyId, activeUser);
    }

    // Endpoint con el nombre del empleado logueado para el saludo de Mis cursos (debe ir antes de :sessionId)
    @Get('me')
    @ApiOperation({ summary: 'Name of the logged employee for the My Courses greeting', description: SWAGGER_AUTH_DESCRIPTION })
    @ApiResponse({ status: 200, description: 'Employee name' })
    @ApiResponse({ status: 404, description: 'The user has no employee in this company' })
    @ApiResponse({ status: 401, description: 'Unauthorized' })
    findMyProfile(
        @Param('companyId', ParseIntPipe) companyId: number,
        @GetActiveUser() activeUser: ActiveUserDto,
    ) {
        return this.courseLearningService.findMyProfile(companyId, activeUser);
    }

    // Endpoint para listar los cursos presenciales y en línea en vivo asignados al empleado logueado
    @Get('live')
    @ApiOperation({ summary: 'List the in-person and live online courses assigned to the logged employee', description: SWAGGER_AUTH_DESCRIPTION })
    @ApiResponse({ status: 200, description: 'Assigned live courses with next session and attendance summary' })
    @ApiResponse({ status: 404, description: 'The user has no employee in this company' })
    @ApiResponse({ status: 401, description: 'Unauthorized' })
    findMyLive(
        @Param('companyId', ParseIntPipe) companyId: number,
        @GetActiveUser() activeUser: ActiveUserDto,
    ) {
        return this.courseLearningService.findMyLiveCourses(companyId, activeUser);
    }

    // Endpoint para abrir un curso asignado (lecciones y quiz SIN respuestas correctas)
    @Get(':sessionId')
    @ApiOperation({ summary: 'Get an assigned async course to take it (quiz without answers)', description: SWAGGER_AUTH_DESCRIPTION })
    @ApiResponse({ status: 200, description: 'Course with modules, lessons and the employee progress' })
    @ApiResponse({ status: 404, description: 'Course not assigned to the employee' })
    @ApiResponse({ status: 401, description: 'Unauthorized' })
    findOne(
        @Param('companyId', ParseIntPipe) companyId: number,
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @GetActiveUser() activeUser: ActiveUserDto,
    ) {
        return this.courseLearningService.findMyCourse(companyId, sessionId, activeUser);
    }

    // Endpoint para ver el detalle de un curso presencial o en vivo del empleado logueado
    @Get('live/:sessionId')
    @ApiOperation({ summary: 'Get the detail of a live course assigned to the logged employee', description: SWAGGER_AUTH_DESCRIPTION })
    @ApiResponse({ status: 200, description: 'Live course detail with classes and attendance' })
    @ApiResponse({ status: 404, description: 'The course is not assigned to the logged employee' })
    @ApiResponse({ status: 401, description: 'Unauthorized' })
    findMyLiveById(
        @Param('companyId', ParseIntPipe) companyId: number,
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @GetActiveUser() activeUser: ActiveUserDto,
    ) {
        return this.courseLearningService.findMyLiveCourseById(companyId, sessionId, activeUser);
    }

    // Endpoint para completar una lección: califica el quiz en el servidor y guarda el avance
    @Post(':sessionId/lessons/:lessonId/progress')
    @ApiOperation({ summary: 'Complete a lesson: grades the quiz on the server and saves progress', description: SWAGGER_AUTH_DESCRIPTION })
    @ApiResponse({ status: 201, description: 'Progress saved' })
    @ApiResponse({ status: 400, description: 'Invalid answers, lesson locked, course not available or video not finished (VIDEO_PENDIENTE)' })
    @ApiResponse({ status: 404, description: 'Course or lesson not found' })
    @ApiResponse({ status: 401, description: 'Unauthorized' })
    submitProgress(
        @Param('companyId', ParseIntPipe) companyId: number,
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Param('lessonId', ParseIntPipe) lessonId: number,
        @Body() submitLessonProgressDto: SubmitLessonProgressDto,
        @GetActiveUser() activeUser: ActiveUserDto,
    ) {
        return this.courseLearningService.submitLessonProgress(companyId, sessionId, lessonId, submitLessonProgressDto, activeUser);
    }

    // Endpoint para registrar actividad del empleado (abrir lección, latido cada 60 s o video_progreso) para el seguimiento
    @Post(':sessionId/activity')
    @ApiOperation({ summary: 'Register employee activity in the course (open lesson, heartbeat or video_progreso) for tracking', description: SWAGGER_AUTH_DESCRIPTION })
    @ApiResponse({ status: 201, description: 'Activity registered. video_progreso marks the video as watched at 90%.' })
    @ApiResponse({ status: 400, description: 'Invalid activity, lesson locked or video progress out of range' })
    @ApiResponse({ status: 404, description: 'Course or lesson not found' })
    @ApiResponse({ status: 401, description: 'Unauthorized' })
    registerActivity(
        @Param('companyId', ParseIntPipe) companyId: number,
        @Param('sessionId', ParseIntPipe) sessionId: number,
        @Body() registerActivityDto: RegisterActivityDto,
        @GetActiveUser() activeUser: ActiveUserDto,
    ) {
        return this.courseLearningService.registerActivity(companyId, sessionId, registerActivityDto, activeUser);
    }
}
