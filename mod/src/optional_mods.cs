using System;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只沿用 Klei 为当前 DLC 加载的程序集。目录、显示名和 DLL 文件存在均不代表可用。</summary>
    internal static class OptionalMods
    {
        private static float next;
        private static JObject Probe(string key, out Assembly dll)
        {
            string assembly, id;
            switch (key)
            {
                case "dss": id = assembly = "SetStartDupes"; break;
                case "cgm": id = assembly = "ClusterTraitGenerationManager"; break;
                case "delivery": id = "Sanchozz.ONIMods.NoManualDelivery"; assembly = "NoManualDelivery"; break;
                default: throw new ArgumentException("Unknown integration");
            }
            dll = null;
            try
            {
                var installed = Global.Instance?.modManager?.mods?.Where(m => m.staticID == id).ToArray();
                if (installed == null) return new JObject { ["state"] = "unavailable" };
                var enabled = installed.Where(m => m.IsEnabledForActiveDlc()).ToArray();
                var active = enabled.Where(m => m.IsActive()).ToArray();
                var owner = active.Length == 1 ? active[0] : null;
                dll = owner?.loaded_mod_data?.dlls?.SingleOrDefault(a => a.GetName().Name == assembly);
                return new JObject {
                    ["state"] = McpOptional.State(installed.Length != 0, enabled.Length != 0, owner != null, dll != null),
                    ["version"] = (owner ?? installed.FirstOrDefault())?.packagedModInfo?.version
                };
            }
            catch (Exception) { dll = null; return new JObject { ["state"] = "unavailable" }; }
        }

        internal static JObject Summary() => new JObject {
            ["dss"] = Probe("dss", out _), ["cgm"] = Probe("cgm", out _), ["delivery"] = Probe("delivery", out _)
        };

        internal static void RefreshStartingStats(MinionStartingStats stats)
        {
            Probe("dss", out var mod);
            if (mod != null) CompatDss.RefreshStartingStats(mod, stats);
        }

        internal static Assembly Require(string key)
        {
            var info = Probe(key, out var dll);
            if (dll == null) throw new InvalidOperationException(key + " is " + info["state"] + " for this DLC");
            return dll;
        }

        internal static void Update(McpDraft draft, bool selecting)
        {
            if (Time.realtimeSinceStartup >= next || (selecting && draft.optional.summary == null))
            {
                next = Time.realtimeSinceStartup + 2;
                draft.optional.summary = Game.Instance == null || selecting ? Summary() : null;
            }
            draft.optional.Pump((op, args) =>
            {
                if (op == "dss_read" || op == "dss_edit")
                {
                    if (!selecting || UnityEngine.Object.FindFirstObjectByType<MinionSelectScreen>() == null)
                        throw new InvalidOperationException("Starting crew is not visible");
                }
                else if (Game.Instance != null) throw new InvalidOperationException("Opening has ended");
                switch (op)
                {
                    case "dss_read": return CompatDss.Read(Require("dss"), args);
                    case "dss_edit": return draft.EditCandidate(() => CompatDss.Apply(Require("dss"), args));
                    case "cgm_read": return CompatCgm.Read(Require("cgm"), args);
                    case "cgm_open":
                        McpInput.Only(args);
                        if (UnityEngine.Object.FindFirstObjectByType<ColonyDestinationSelectScreen>() == null)
                            throw new InvalidOperationException("Open the world selection screen first");
                        return CompatCgm.Open(Require("cgm"));
                    case "cgm_validate": return CompatCgm.CheckOrApply(Require("cgm"), args, apply:false);
                    case "cgm_apply": return CompatCgm.CheckOrApply(Require("cgm"), args, apply:true);
                    default: throw new ArgumentException("Unsupported opening operation");
                }
            });
        }

        internal static JObject Query(JObject query)
        {
            var args = (JObject)query.DeepClone();
            args.Remove("group");
            return JObject.FromObject(CompatDss.Read(Require("dss"), args));
        }
    }
}
