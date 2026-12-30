import { blank } from "./blank";
import type { Template } from "./common";
import { emergencyAssistance } from "./emergency-assistance";
import { homeRepair } from "./home-repair";
import { workforce } from "./workforce";
/** To add a template, write one file like these and list it here. Tests check each one can be published as it is. */
export const TEMPLATES: Template[] = [homeRepair, emergencyAssistance, workforce, blank];
