import { useEffect, useState } from "react";
import type { InstanceInfo } from "@frame/shared";
import { api, codeOf } from "../api";
import { errorText, t } from "../i18n";
import { Loading, Notice, PageHead } from "../ui";

export function Instance() {
  const [info, setInfo] = useState<InstanceInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<InstanceInfo>("/instance").then(setInfo).catch(e => setError(errorText(codeOf(e)))); }, []);

  return (
    <>
      <PageHead kicker={t("instance.kicker")} title={t("instance.title")} lead={t("instance.lead")} />
      {error && <Notice tone="error">{error}</Notice>}
      {!info && !error && <Loading />}
      {info && (
        <section className="panel">
          <dl className="facts wide">
            <div><dt>{t("instance.appUrl")}</dt><dd><code>{info.appUrl}</code></dd></div>
            <div><dt>{t("instance.authMode")}</dt><dd>{t(`instance.auth.${info.authMode}`)} <code className="dim">{info.authMode}</code></dd></div>
            {info.authMode === "oidc" && <div><dt>{t("instance.breakGlass")}</dt><dd>{info.breakGlass ? t("common.on") : t("common.off")}</dd></div>}
            <div>
              <dt>{t("instance.oidc")}</dt>
              <dd>{info.oidc ? (
                <dl className="sub">
                  <div><dt>{t("instance.oidcIssuer")}</dt><dd><code>{info.oidc.issuer}</code></dd></div>
                  <div><dt>{t("instance.oidcButton")}</dt><dd>{info.oidc.buttonText}</dd></div>
                  <div><dt>{t("instance.oidcAdminGroups")}</dt><dd>{info.oidc.adminGroups ? t("common.on") : t("common.off")}</dd></div>
                </dl>
              ) : t("instance.oidcNone")}</dd>
            </div>
            <div><dt>{t("instance.ancestors")}</dt><dd><code>{info.frameAncestors}</code></dd></div>
            <div><dt>{t("instance.immich")}</dt><dd>{info.immichUrl ? <code>{info.immichUrl}</code> : t("common.none")}</dd></div>
            {info.albumFilter && <div><dt>{t("instance.albumFilter")}</dt><dd>{t("instance.albumFilterOn")}</dd></div>}
            <div><dt>{t("instance.build")}</dt><dd><code>{info.buildId}</code></dd></div>
          </dl>
          <p className="hint">{t("instance.docs")}</p>
        </section>
      )}
    </>
  );
}
