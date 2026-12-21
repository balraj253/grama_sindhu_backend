import { Router } from "express";
import { loadUser } from "../middleware/auth.js";
import { adminRouter } from "./admin.routes.js";
import { agentRouter } from "./agent.routes.js";
import { authRouter } from "./auth.routes.js";
import { availabilityRouter } from "./availability.routes.js";
import { enquiriesRouter } from "./enquiries.routes.js";
import { healthRouter } from "./health.routes.js";
import { locationsRouter } from "./locations.routes.js";

export const apiRouter = Router();

apiRouter.use("/health", healthRouter);

// Public: website enquiry flow
apiRouter.use("/availability", availabilityRouter);
apiRouter.use("/locations", locationsRouter);
apiRouter.use("/enquiries", enquiriesRouter);

// Staff: login and the admin area
apiRouter.use("/auth", loadUser, authRouter);
apiRouter.use("/admin", loadUser, adminRouter);

// Agents: their own pages (/agent on the website)
apiRouter.use("/agent", loadUser, agentRouter);
