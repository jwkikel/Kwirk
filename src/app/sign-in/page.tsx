import { redirect } from "next/navigation";
import { getActor } from "@/modules/auth/current";
import { safeNext } from "@/modules/auth/validation";
import AuthForms from "./AuthForms";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; mode?: string }>;
}) {
  const sp = await searchParams;
  const next = safeNext(sp.next); // never redirect off-site
  if ((await getActor()).user) redirect(next);
  return <AuthForms next={next} initialMode={sp.mode === "signup" ? "signup" : "signin"} />;
}
