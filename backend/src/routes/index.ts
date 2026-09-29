import { Router, type IRouter } from "express";
import { requireAuth } from "../middleware/auth";
import healthRouter       from "./health";
import authRouter         from "./auth";
import dashboardRouter    from "./dashboard";
import workersRouter      from "./workers";
import camerasRouter      from "./cameras";
import zonesRouter        from "./zones";
import sensorsRouter      from "./sensors";
import alertsRouter       from "./alerts";
import warningLogsRouter  from "./warning-logs";
import reportsRouter      from "./reports";
import settingsRouter     from "./settings";
import inferenceRouter    from "./inference";

const router: IRouter = Router();

// Public routes — no auth required
router.use(healthRouter);
router.use(authRouter);

// All routes below require a valid session.
// Individual write operations have per-route role checks (see each router file).
router.use(requireAuth);
router.use(dashboardRouter);
router.use(workersRouter);
router.use(camerasRouter);
router.use(zonesRouter);
router.use(sensorsRouter);
router.use(alertsRouter);
router.use(warningLogsRouter);
router.use(reportsRouter);
router.use(settingsRouter);
router.use(inferenceRouter);

export default router;
