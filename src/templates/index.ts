import { blank } from "./blank";
import { communityOutreach } from "./community-outreach";
import type { Template } from "./common";
import { emergencyAssistance } from "./emergency-assistance";
import { homeRepair } from "./home-repair";
import { workforce } from "./workforce";
/** To add a template, write one file like these and list it here. Tests check each one can be published as it is. */
export const TEMPLATES: Template[] = [communityOutreach, homeRepair, emergencyAssistance, workforce, blank];
