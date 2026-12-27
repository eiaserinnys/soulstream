import { personalSkills, personalFailure } from "../skills/personal_skills.js";
import { errorResult, jsonResult, type skillTools } from "@soulstream/mcp-contract";
import { rankByRelevance } from "../relevance/typesafe_client.js";
import {
  CatalogFetchError,
  catalogEvaluationText,
  loadAtomNodeBody,
  loadAtomNodeMetadata,
  loadDomainCatalog,
  loadSkillCatalog,
  rankAndComposeCatalogs,
} from "../skills/skill_catalog.js";
import { atomFetchConfigFromSkills, resolveAtomFetchConfig } from "../skills/atom_fetch_config.js";
import { compileSkill, IncludeResolutionError } from "../skills/skill_compile.js";
import { rankSkillsLexically } from "../skills/skill_lexical_search.js";
import type { McpToolHandler, McpCallContext } from "./types.js";

function catalogLoadError(error: unknown, fallback: string): string {
  if (error instanceof Error && (
    error.message === "Skill catalog response was truncated" ||
    error.message === "Domain catalog response was truncated"
  )) return error.message;
  if (error instanceof CatalogFetchError) return `${fallback}: ${error.reason}`;
  return fallback;
}

const SCRIPT_FOLDER_GUIDE =
  "스크립트만 든 공통 파일 폴더는 load_skill 대상이 아니며 $AGENT_COMMON_FILES_DIR/skills/<이름>/scripts/ 아래 파일을 경로로 직접 실행합니다.";

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      const substitution = previous[column - 1]! + (left[row - 1] === right[column - 1] ? 0 : 1);
      current.push(Math.min(previous[column]! + 1, current[column - 1]! + 1, substitution));
    }
    previous = current;
  }
  return previous[right.length]!;
}

function similarNames(requested: string, names: readonly string[]): string[] {
  const target = requested.trim().toLowerCase();
  const maxDistance = Math.min(3, Math.floor(target.length / 3));
  return names
    .map((name) => ({ name, lower: name.toLowerCase() }))
    .map(({ name, lower }) => ({ name, lower, distance: editDistance(target, lower) }))
    .filter(({ lower, distance }) => lower.includes(target) || target.includes(lower) || distance <= maxDistance)
    .sort((left, right) => left.distance - right.distance || left.name.localeCompare(right.name))
    .slice(0, 3)
    .map(({ name }) => name);
}

function skillNotFound(name: string, visibleNames: readonly string[]) {
  const similar = similarNames(name, visibleNames);
  return errorResult([
    `Skill not found: ${name}`,
    ...(similar.length > 0 ? [`비슷한 이름: ${similar.join(", ")}`] : []),
    SCRIPT_FOLDER_GUIDE,
  ].join("\n"));
}

export const skillHandlers = {
  search_skills: async (options, { query, limit }, context?: McpCallContext) => {
      const skills = options.skills;
      if (!skills || !skills.logger) return errorResult("skill search is not configured");
      if (!skills.nodeId || !skills.catalogsNodeId) return errorResult("설정 창 설치 환경 탭에서 카탈로그를 정하세요.");
      const nodeId = skills.nodeId;
      const atom = await resolveAtomFetchConfig(atomFetchConfigFromSkills(skills));
      let catalog;
      try {
        catalog = await loadSkillCatalog({
          nodeId,
          atom,
          logger: skills.logger,
          httpClient: skills.httpClient,
        });
      } catch (error) {
        return errorResult(catalogLoadError(error, "Failed to load skill catalog"));
      }

      const own = await personalSkills(options, context);
      const needle = String(query).trim().toLowerCase();
      const matches = own?.fullNames?.filter(name => name.toLowerCase().includes(needle)).slice(0, Number(limit ?? 5));
      const personal = matches?.length ? {personal_matches: matches} : {};
      const exact = catalog.find((entry) =>
        entry.name.trim().toLowerCase() === String(query).trim().toLowerCase(),
      );
      if (exact) {
        return jsonResult({
          ...personal, mode: "exact",
          query,
          matches: [{
            name: exact.name,
            description: exact.description,
            body_node_id: exact.bodyNodeId,
            score: 1,
          }],
        });
      }

      const lexicalResult = () => jsonResult({
        ...personal, mode: "lexical",
        query,
        matches: rankSkillsLexically(String(query), catalog, (limit as number | undefined) ?? 5).map(({ entry, score }) => ({
          name: entry.name,
          description: entry.description,
          body_node_id: entry.bodyNodeId,
          score,
        })),
      });
      const apiKey = skills.typesafeApiKey;
      if (!apiKey || own?.entries?.some(row => needle.includes(row.name.toLowerCase())) || (options.teamSearch && needle.includes("/"))) return lexicalResult();

      try {
        const ranked = await rankByRelevance({
          query: String(query),
          items: catalog.map((entry) => ({
            key: entry.name,
            text: `${entry.name}: ${entry.description}`,
          })),
          apiKey,
        });
        const entryByName = new Map(catalog.map((entry) => [entry.name, entry]));
        return jsonResult({
          ...personal, mode: "ranked",
          query,
          matches: ranked.slice(0, (limit as number | undefined) ?? 5).flatMap(({ key, score }) => {
            const entry = entryByName.get(key);
            return entry ? [{
              name: entry.name,
              description: entry.description,
              body_node_id: entry.bodyNodeId,
              score,
            }] : [];
          }),
        });
      } catch (error) {
        skills.logger.warn(
          { err: error, candidates: catalog.length },
          "[skills] search_skills ranking failed; falling back to lexical",
        );
        return lexicalResult();
      }
  },
  match_skill_catalogs: async (options, { intent, skill_name, limit }) => {
    const skills = options.skills;
    if (!skills || !skills.logger) return errorResult("skill catalog matching is not configured");

    if (!skills.catalogsNodeId || !skills.nodeId) return errorResult("설정 창 설치 환경 탭에서 카탈로그를 정하세요.");
    const atom = await resolveAtomFetchConfig(atomFetchConfigFromSkills(skills));
    let catalogs;
    try {
      catalogs = await loadDomainCatalog({
        nodeId: skills.catalogsNodeId ?? "",
        atom,
        logger: skills.logger,
        httpClient: skills.httpClient,
      });
    } catch (error) {
      return errorResult(catalogLoadError(error, "Failed to load domain catalog"));
    }

    let skill;
    if (skill_name) {
      let skillCatalog;
      try {
        skillCatalog = await loadSkillCatalog({
          nodeId: skills.nodeId,
          atom,
          logger: skills.logger,
          httpClient: skills.httpClient,
        });
      } catch (error) {
        return errorResult(catalogLoadError(error, "Failed to load skill catalog"));
      }
      skill = skillCatalog.find((entry) =>
        entry.name.trim().toLowerCase() === String(skill_name).trim().toLowerCase(),
      );
    }

    const apiKey = skills.typesafeApiKey;
    if (!apiKey) return errorResult("TYPESAFE_API_KEY is not configured");

    try {
      const jevScores = await rankByRelevance({
        query: String(intent),
        items: catalogs.map((catalog) => ({ key: catalog.name, text: catalogEvaluationText(catalog) })),
        apiKey,
        ...(skill ? { context: { skill_name: skill.name, skill_description: skill.description } } : {}),
      });
      return jsonResult(rankAndComposeCatalogs({
        skill,
        catalogs,
        jevScores,
        limit: (limit as number | undefined) ?? 5,
      }));
    } catch (error) {
      skills.logger.warn(
        { err: error, intent, candidates: catalogs.length },
        "[skills] match_skill_catalogs ranking failed",
      );
      return errorResult("Skill catalog matching failed");
    }
  },
  put_skill_lint_report: async (options, { report }, context) => {
    const store = options.skillLintReport;
    if (!store) return errorResult("skill lint report storage is not configured");
    const body = report as Record<string, unknown>;
    if (typeof body.generated_at !== "string" || !Array.isArray(body.skills)) {
      return errorResult("린트 보고는 generated_at 문자열과 skills 배열을 가진 객체여야 합니다.");
    }
    // 반복 예약 실행이 올린 보고만 verify_job_id를 새로 잇고, 그 밖에는 store가 이전 값을 유지한다.
    const run = context.callerSessionId
      ? await options.recurringJobs.service.getRunBySessionId(context.callerSessionId)
      : null;
    await store.put({
      report: body,
      sessionId: context.callerSessionId,
      nodeId: context.nodeId,
      verifyJobId: run?.jobId ?? null,
    });
    return jsonResult({
      ok: true,
      generated_at: body.generated_at,
      skill_count: body.skills.length,
      catalog_count: Array.isArray(body.catalogs) ? body.catalogs.length : 0,
    });
  },
  load_skill: async (options, { name, intent, pins }, context?: McpCallContext) => {
    const skills = options.skills;
    if (!skills?.logger) return errorResult("skill loading is not configured");

    if (!skills.nodeId || !skills.catalogsNodeId) return errorResult("설정 창 설치 환경 탭에서 카탈로그를 정하세요.");
    const deadlineAt = Date.now() + 170_000;
    const atom = await resolveAtomFetchConfig(atomFetchConfigFromSkills(skills));
    let catalog;
    try {
      catalog = await loadSkillCatalog({
        nodeId: skills.nodeId,
        atom,
        logger: skills.logger,
        httpClient: skills.httpClient,
      });
    } catch (error) {
      return errorResult(catalogLoadError(error, "Failed to load skill catalog"));
    }

    const skill = catalog.find((entry) =>
      entry.name.trim().toLowerCase() === String(name).trim().toLowerCase(),
    );
    if (!skill) {
      const visibleNames = catalog.map((item) => item.name);
      try {
        const catalogs = await loadDomainCatalog({
          nodeId: skills.catalogsNodeId ?? "",
          atom,
          logger: skills.logger,
          httpClient: skills.httpClient,
        });
        visibleNames.push(...catalogs.map((item) => item.name));
        const requestedName = String(name).trim().toLowerCase();
        const entry = catalogs.find((item) =>
          [item.name, ...(item.aliases ?? [])].some((candidate) => candidate.trim().toLowerCase() === requestedName),
        );
        if (entry) {
          const body = await loadAtomNodeBody({
            bodyNodeId: entry.bodyNodeId, nodeId: skills.nodeId, atom, logger: skills.logger, httpClient: skills.httpClient,
          });
          return jsonResult({
            kind: "catalog",
            name: entry.name,
            description: entry.description,
            body_node_id: entry.bodyNodeId,
            compiled_markdown: body.markdown,
            shards: (entry.shards ?? []).map((shard) => ({ name: shard.name, node_id: shard.nodeId })),
            note: `${entry.name}은 스킬이 아니라 도메인 카탈로그입니다. 본문을 참고하고, 샤드가 필요하면 node_id를 compile_subtree로 읽으세요.`,
          });
        }
        const own = await personalSkills(options, context, String(name).trim());
        if (own?.error) return errorResult(own.error);
        if (own?.entries) {
          const entry = own.entries.find((row) => row.name.toLowerCase() === requestedName);
          if (entry) {
            const sharedNames = new Set(
              [...visibleNames, ...catalogs.flatMap((c) => c.aliases ?? [])].map((n) => n.trim().toLowerCase()),
            );
            try {
              return jsonResult(
                await compileSkill({
                  skill: entry,
                  body: await own.readBody(entry.bodyNodeId),
                  skills: [...catalog, ...own.entries.filter((row) => !sharedNames.has(row.name.toLowerCase()))],
                  loadCatalogs: async () => catalogs,
                  readBody: (bodyNodeId, opts) =>
                    bodyNodeId.startsWith("personal:")
                      ? own.readBody(bodyNodeId)
                      : loadAtomNodeBody({
                          bodyNodeId,
                          nodeId: skills.nodeId!,
                          atom,
                          logger: skills.logger!,
                          httpClient: skills.httpClient,
                          ...opts,
                        }),
                  score: async () => {
                    throw new Error("Personal skills use local selection");
                  },
                  ...(typeof intent === "string" ? { intent } : {}),
                  ...(Array.isArray(pins) ? { pins: pins as string[] } : {}),
                  deadlineAt,
                }),
              );
            } catch (error) {
              if (error instanceof IncludeResolutionError) return errorResult(error.message);
              if (own.explicit) return errorResult(personalFailure(error));
            }
          }
        }
      } catch {
        return skillNotFound(String(name), visibleNames);
      }
      return skillNotFound(String(name), visibleNames);
    }
    if (!skill.nodeId) return errorResult(`Skill catalog entry has no source node id: ${skill.name}`);

    try {
      const [entryMetadata, body] = await Promise.all([
        loadAtomNodeMetadata({ bodyNodeId: skill.nodeId, nodeId: skills.nodeId, atom, logger: skills.logger, httpClient: skills.httpClient }),
        loadAtomNodeBody({ bodyNodeId: skill.bodyNodeId, nodeId: skills.nodeId, atom, logger: skills.logger, httpClient: skills.httpClient }),
      ]);
      return jsonResult(await compileSkill({
        skill,
        entryVersion: entryMetadata.version,
        body,
        skills: catalog,
        readBody: (bodyNodeId, readOptions) => loadAtomNodeBody({
          bodyNodeId,
          nodeId: skills.nodeId,
          atom,
          logger: skills.logger!,
          httpClient: skills.httpClient,
          ...(readOptions?.depth !== undefined ? { depth: readOptions.depth } : {}),
        }),
        loadCatalogs: () => loadDomainCatalog({
          nodeId: skills.catalogsNodeId ?? "",
          atom,
          logger: skills.logger!,
          httpClient: skills.httpClient,
        }),
        score: async ({ query, items, context, timeoutMs }) => {
          if (!skills.typesafeApiKey) throw new Error("Typesafe API key is unavailable");
          return rankByRelevance({
            query,
            items,
            context,
            timeoutMs,
            strictScores: true,
            apiKey: skills.typesafeApiKey,
          });
        },
        ...(typeof intent === "string" ? { intent } : {}),
        ...(Array.isArray(pins) ? { pins: pins as string[] } : {}),
        deadlineAt,
      }));
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : "Skill loading failed");
    }
  },
} satisfies Record<keyof typeof skillTools, McpToolHandler>;
