import { requirePage } from "@/modules/auth/guards";
import SettingsForms from "./SettingsForms";

export default async function SettingsPage() {
  const actor = await requirePage("user", "/me/settings");
  return <SettingsForms email={actor.user!.email} displayName={actor.user!.displayName} role={actor.user!.role} />;
}
