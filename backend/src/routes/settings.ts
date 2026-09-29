import { Router, type IRouter } from "express";
import { z } from "zod";
import { settings } from "../lib/mock-data";
import { validateBody } from "../middleware/validate";
import { requireRole } from "../middleware/rbac";

const ThresholdPair = z.object({
  warning:  z.number().positive(),
  critical: z.number().positive(),
}).refine(d => d.critical > d.warning, { message: "critical must be greater than warning" });

const SettingsUpdateSchema = z.object({
  factoryName:                z.string().min(1).max(200).optional(),
  factoryLocation:            z.string().max(200).optional(),
  voiceAlertEnabled:          z.boolean().optional(),
  voiceLanguage:              z.string().max(10).optional(),
  alertRepeatIntervalSeconds: z.number().int().min(5).max(3600).optional(),
  rfidEnabled:                z.boolean().optional(),
  notificationEmail:          z.string().email().or(z.literal("")).optional(),
  notificationWebhook:        z.string().url().or(z.literal("")).optional(),
  sensorThresholds:           z.object({
    temperature: ThresholdPair,
    gas:         ThresholdPair,
    humidity:    ThresholdPair,
  }).partial().optional(),
});

const router: IRouter = Router();

router.get("/settings", async (_req, res): Promise<void> => {
  res.json(settings);
});

router.patch("/settings", requireRole("admin"), validateBody(SettingsUpdateSchema), async (req, res): Promise<void> => {
  const {
    factoryName, factoryLocation, voiceAlertEnabled, voiceLanguage,
    alertRepeatIntervalSeconds, rfidEnabled, sensorThresholds,
    notificationEmail, notificationWebhook,
  } = req.body ?? {};

  if (factoryName !== undefined) settings.factoryName = factoryName;
  if (factoryLocation !== undefined) settings.factoryLocation = factoryLocation;
  if (voiceAlertEnabled !== undefined) settings.voiceAlertEnabled = voiceAlertEnabled;
  if (voiceLanguage !== undefined) settings.voiceLanguage = voiceLanguage;
  if (alertRepeatIntervalSeconds !== undefined) settings.alertRepeatIntervalSeconds = alertRepeatIntervalSeconds;
  if (rfidEnabled !== undefined) settings.rfidEnabled = rfidEnabled;
  if (sensorThresholds !== undefined) settings.sensorThresholds = { ...settings.sensorThresholds, ...sensorThresholds };
  if (notificationEmail !== undefined) settings.notificationEmail = notificationEmail;
  if (notificationWebhook !== undefined) settings.notificationWebhook = notificationWebhook;

  res.json(settings);
});

export default router;
