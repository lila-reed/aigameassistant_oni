using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>只读取存档的原生沙盒资格；不设置游戏模式、调试模式或工具栏开关。</summary>
    internal static class SandboxCommands
    {
        private const int MAX_CELLS = 256;
        private const float DEFAULT_K = 293.15f;
        // JSON 小数先按 double 校验。0.001f 略大于 0.001，直接提升精度会误拒恰好 1 克。
        private const double MIN_MASS = 0.001;
        private const float MAX_MASS = 100000f;
        private const string RECT = "world,x,y[,width,height] bottom left, max 256 cells";
        private const string PAINT = " element,massKg[,temperatureK,disease,diseaseCount,backwall]";
        /// <summary>每次卸载都更换会话标识，防止跨档或重启后的旧计划落入新存档。</summary>
        internal static string Session { get; private set; } = Guid.NewGuid().ToString("N");
        internal static void Reset() => Session = Guid.NewGuid().ToString("N");
        internal static bool Enabled => SaveGame.Instance != null && SaveGame.Instance.sandboxEnabled;

        /// <summary>将动作名称和参数追加到游戏目录。</summary>
        internal static void Describe(JObject actions)
        {
            actions["sandbox_paint"] = RECT + PAINT;
            actions["sandbox_flood"] = RECT + PAINT + " (connected component of origin within rectangle)";
            actions["sandbox_sprinkle"] = RECT + PAINT + ",density (0..1),seed (integer)";
            actions["sandbox_heat"] = RECT + " exactly one of temperatureK / deltaK";
            actions["sandbox_clear"] = RECT + " clear floor entities, preserve duplicants";
            actions["sandbox_destroy"] = RECT + " erase matter, objects and natural backwall; can expose space. For a single building use sandbox_remove; recheck cells(backwall:true).";
            actions["sandbox_reveal"] = RECT + " reveal fog";
            actions["sandbox_unentomb_geyser"] = "session,world,x,y,id native Dig of a visible geyser footprint, may release heat and fluid";
            actions["sandbox_apply_valve_flow"] = "session,world,x,y,id,flowKgPerSecond: apply an already selected flow to a visible manual gas or liquid valve while paused";
            actions["sandbox_debris"] = "world,x,y,element (solid),massKg[,temperatureK]";
            actions["sandbox_story"] = "world,x,y,storyId,allowSimulation=true. Native template temporarily resumes simulation.";
            SandboxBuild.Describe(actions);
            SandboxEntities.Describe(actions);
        }

        /// <summary>存档资格与玩家当前是否显示工具栏是两个不同的状态。</summary>
        internal static JObject Status(JObject query)
        {
            Only(query,"group");
            var paused = SpeedControlScreen.Instance.IsPaused;
            var menu = SandboxToolParameterMenu.instance;
            return JObject.FromObject(new {
                enabled = Enabled, session = Session, toolbarActive = Game.Instance.SandboxModeActive,
                instantBuildSelected = menu != null && menu.settings != null && menu.settings.InstantBuild,
                world = ClusterManager.Instance.activeWorldId, paused, writable = Enabled && paused,
                maxCells = MAX_CELLS, temperature = "K (1..9999)",
                diseases = Db.Get().Diseases.resources.Select(d => d.Id),
                stories = Db.Get().Stories.resources.Where(s => s.sandboxStampTemplateId != null).Select(s => s.Id)
            });
        }

        /// <summary>所有坐标必须位于当前活动世界内。只有揭示工具允许以迷雾格为目标。</summary>
        private static int Target(JObject args, bool reveal = false)
        {
            int c = Grid.XYToCell(Int(args,"x",0,Grid.WidthInCells-1),Int(args,"y",0,Grid.HeightInCells-1));
            if (Int(args,"world",0,254) != ClusterManager.Instance.activeWorldId) throw new ArgumentException("Not active world");
            Validate(c,reveal);
            return c;
        }

        private static void Validate(int c, bool reveal)
        {
            if (!Grid.IsWorldValidCell(c) || Grid.WorldIdx[c] != ClusterManager.Instance.activeWorldId ||
                (!reveal && (!Grid.IsVisible(c) || Grid.Element[c].id == SimHashes.Unobtanium || Grid.Element[c].id == SimHashes.Void)))
                throw new ArgumentException("Hidden, protected or foreign sandbox cell");
        }

        /// <summary>读出可复用于画笔的参数，绝不改变玩家画笔。</summary>
        internal static JObject Sample(JObject args)
        {
            Only(args,"group","world","x","y");
            int c = Target(args);
            var wall = BackwallManager.At(c);
            return JObject.FromObject(new {
                element = Grid.Element[c].id.ToString(), massKg = Grid.Mass[c], temperatureK = Grid.Temperature[c],
                diseaseIdx = Grid.DiseaseIdx[c], diseaseCount = Grid.DiseaseCount[c],
                backwall = wall.Element == null ? null : new { element = wall.Element.id.ToString(), massKg = wall.Mass, temperatureK = wall.Temperature }
            });
        }

        /// <summary>严格的有限实数，禁止浮点溢出、NaN 和字符串转换。</summary>
        private static float Number(JObject a, string key, double min, double max, float? fallback = null)
        {
            var v = a[key];
            if (v == null && fallback.HasValue) return fallback.Value;
            if (v == null || (v.Type != JTokenType.Integer && v.Type != JTokenType.Float) ||
                !((double)v >= min && (double)v <= max)) throw new ArgumentException("Invalid number: " + key);
            return (float)v;
        }

        /// <summary>复用原生选择器的可见元素条件，不接受任意预制对象名。</summary>
        private static Element Material(JObject a)
        {
            string id = Text(a,"element");
            var e = ElementLoader.elements.FirstOrDefault(item => item.id.ToString() == id);
            if (e == null || e.disabled || e.id == SimHashes.Unobtanium || e.id == SimHashes.Void ||
                e.oreTags.Contains(GameTags.HideFromSpawnTool)) throw new ArgumentException("Not a sandbox element");
            return e;
        }

        /// <summary>先检查整个矩形范围。填充分量使用四邻接，不越过请求边界。</summary>
        private static List<int> Region(int start, JObject args, string action, bool wall)
        {
            int width = Int(args,"width",1,MAX_CELLS,1), height = Int(args,"height",1,MAX_CELLS,1);
            var p = Grid.CellToXY(start);
            if (width*height>MAX_CELLS || p.x+width>Grid.WidthInCells || p.y+height>Grid.HeightInCells)
                throw new ArgumentException("Sandbox region outside limits");
            var cells = new List<int>();
            for (int y=0;y<height;y++)
            for (int x=0;x<width;x++)
            {
                int cell = Grid.XYToCell(p.x+x,p.y+y);
                Validate(cell,action=="sandbox_reveal");
                cells.Add(cell);
            }
            if (action=="sandbox_sprinkle")
            {
                var rng = new System.Random(Int(args,"seed",0,int.MaxValue));
                float density = Number(args,"density",0,1);
                return cells.Where(c => rng.NextDouble()<density).ToList();
            }
            if (action!="sandbox_flood") return cells;
            var matches = new HashSet<int>(cells.Where(c => wall
                ? BackwallManager.At(c).Element == BackwallManager.At(start).Element
                : Grid.Element[c] == Grid.Element[start]));
            var found = new List<int> {start};
            matches.Remove(start);
            for (int i=0;i<found.Count;i++)
            {
                int c = found[i];
                foreach (int next in new[] { Grid.CellAbove(c), Grid.CellBelow(c), Grid.CellLeft(c), Grid.CellRight(c) })
                    if (matches.Remove(next)) found.Add(next);
            }
            return found;
        }

        /// <summary>统一入口在游戏主线程逐次重查，沙盒被禁用或已开动模拟时拒绝写入。</summary>
        internal static JObject Execute(string action, JObject args)
        {
            if (!Enabled || !SpeedControlScreen.Instance.IsPaused) throw new InvalidOperationException("Requires sandbox-enabled save and pause");
            if ((action=="sandbox_unentomb_geyser" || action=="sandbox_apply_valve_flow") && args["session"]==null)
                throw new ArgumentException("Expected sandbox session");
            if (args["session"] != null)
            {
                if (Text(args,"session") != Session) throw new InvalidOperationException("Sandbox session changed");
                args = (JObject)args.DeepClone();
                args.Remove("session");
            }
            int start = Target(args,action=="sandbox_reveal");
            switch (action)
            {
                case "sandbox_build": case "sandbox_remove": case "sandbox_connect":
                    return SandboxBuild.Execute(action,args,start);
                case "sandbox_story": return Story(args,start);
                case "sandbox_unentomb_geyser": return UnentombGeyser(args,start);
                case "sandbox_apply_valve_flow": return ApplyValveFlow(args,start);
                case "sandbox_debris":
                    Only(args,"world","x","y","element","massKg","temperatureK");
                    var element = Material(args);
                    if (!element.IsSolid || Grid.Solid[start]) throw new ArgumentException("Expected loose solid at open cell");
                    var debris = element.substance.SpawnResource(Grid.CellToPosCCC(start,Grid.SceneLayer.Ore),
                        Number(args,"massKg",MIN_MASS,MAX_MASS), Number(args,"temperatureK",1,9999,DEFAULT_K),byte.MaxValue,0,true);
                    if (debris == null) throw new InvalidOperationException("Resource unavailable");
                    return JObject.FromObject(new { cell=start, id=debris.GetComponent<KPrefabID>().InstanceID, element=element.id.ToString() });
                case "sandbox_clear": case "sandbox_destroy": case "sandbox_reveal":
                    Only(args,"world","x","y","width","height");
                    break;
                case "sandbox_heat":
                    Only(args,"world","x","y","width","height","temperatureK","deltaK");
                    if ((args["temperatureK"] == null) == (args["deltaK"] == null)) throw new ArgumentException("Expected one temperature or delta");
                    break;
                case "sandbox_paint": case "sandbox_flood": case "sandbox_sprinkle":
                    return Paint(action,args,start);
                default: return SandboxEntities.Execute(action,args,start);
            }
            var cells = Region(start,args,action,false);
            if (action=="sandbox_destroy") Protect(cells,true);
            float temp = 0;
            if (action == "sandbox_heat") temp = args["deltaK"] != null
                ? Number(args,"deltaK",-9999,9999) : Number(args,"temperatureK",1,9999);
            int accepted=0;
            foreach (int c in cells)
            {
                switch (action)
                {
                    case "sandbox_clear": if (!GameUtil.ClearCell(c,deleteMinions:false)) continue; break;
                    case "sandbox_reveal": Grid.Reveal(c,byte.MaxValue,forceReveal:true); break;
                    case "sandbox_destroy": GameUtil.DestroyCell(c,CellEventLogger.Instance.SandBoxTool,deleteMinions:false); break;
                    case "sandbox_heat":
                        if (Grid.Mass[c]<=0 || Grid.Foundation[c]) continue;
                        float k = args["deltaK"] != null ? Mathf.Clamp(Grid.Temperature[c]+temp,1,9999) : temp;
                        SimMessages.ReplaceElement(c,Grid.Element[c].id,CellEventLogger.Instance.SandBoxTool,Grid.Mass[c],k,Grid.DiseaseIdx[c],Grid.DiseaseCount[c]);
                        break;
                }
                accepted++;
            }
            return JObject.FromObject(new { accepted, cell=start });
        }

        /// <summary>只将已经设置的普通阀目标应用到原生流量，不修改目标或自动阀。</summary>
        private static JObject ApplyValveFlow(JObject args, int start)
        {
            Only(args,"world","x","y","id","flowKgPerSecond");
            if (GameApi.PauseLocked(SpeedControlScreen.Instance)) throw new InvalidOperationException("Pause is locked");
            int id = Int(args,"id",1,int.MaxValue);
            var obj = Grid.Objects[start,(int)ObjectLayer.Building];
            var building = obj == null ? null : obj.GetComponent<Building>();
            var valve = obj == null ? null : obj.GetComponent<Valve>();
            var valveBase = obj == null ? null : obj.GetComponent<ValveBase>();
            string prefab = building?.Def?.PrefabID;
            if (building == null || valve == null || valveBase == null || Grid.PosToCell(building)!=start ||
                obj.GetComponent<KPrefabID>()?.InstanceID!=id ||
                !((prefab=="GasValve" && valveBase.conduitType==ConduitType.Gas) ||
                  (prefab=="LiquidValve" && valveBase.conduitType==ConduitType.Liquid)))
                throw new ArgumentException("Expected matching manual gas or liquid valve id and origin");
            return SandboxValveFlow.Apply(Number(args,"flowKgPerSecond",0,valve.MaxFlow),valve.MaxFlow,
                () => valve.DesiredFlow, () => valveBase.CurrentFlow, () => valve.UpdateFlow(), id);
        }

        /// <summary>只调用原生露出操作。喷口本体、底座和周围未占用的岩层不参与擦除。</summary>
        private static JObject UnentombGeyser(JObject args, int start)
        {
            Only(args,"world","x","y","id");
            if (GameApi.PauseLocked(SpeedControlScreen.Instance)) throw new InvalidOperationException("Pause is locked");
            int id = Int(args,"id",1,int.MaxValue);
            var obj = Grid.Objects[start,(int)ObjectLayer.Building];
            var geyser = obj == null ? null : obj.GetComponent<Geyser>();
            if (geyser == null || Grid.PosToCell(geyser)!=start || obj.GetComponent<KPrefabID>()?.InstanceID!=id)
                throw new ArgumentException("Expected matching geyser id and origin");
            var offsets = obj.GetComponent<OccupyArea>()?.OccupiedCellsOffsets;
            if (offsets == null || offsets.Length==0 || offsets.Length>MAX_CELLS)
                throw new InvalidOperationException("Unknown geyser footprint");
            var solids = new List<int>();
            foreach (var offset in offsets)
            {
                int cell = Grid.OffsetCell(start,offset);
                Validate(cell,false);
                var building = Grid.Objects[cell,(int)ObjectLayer.Building];
                if (Grid.Foundation[cell] || (building!=null && building!=obj))
                    throw new ArgumentException("Occupied geyser footprint");
                if (Grid.Solid[cell]) solids.Add(cell);
            }
            if (solids.Count>0)
            {
                Protect(solids,true);
                geyser.Unentomb();
            }
            return JObject.FromObject(new { id, cell=start, accepted=solids.Count, requestedCells=solids });
        }

        /// <summary>避免误删打印舱、掩埋复制人或直接覆盖已有建筑。</summary>
        private static void Protect(List<int> cells, bool destroy)
        {
            foreach (int c in cells)
            {
                var obj = Grid.Objects[c,(int)ObjectLayer.Building];
                if (destroy ? obj != null && obj.GetComponent<Building>()?.Def?.PrefabID == "Headquarters"
                    : Grid.Foundation[c] || obj != null) throw new ArgumentException("Protected or occupied cell: " + c);
            }
            foreach (var d in Components.LiveMinionIdentities)
            {
                if (d==null) continue;
                int c=Grid.PosToCell(d);
                if (cells.Contains(c) || cells.Contains(Grid.CellAbove(c))) throw new ArgumentException("Duplicant in region");
            }
        }

        /// <summary>画笔、连通填充和可复现的散布均通过原生模拟队列生效。</summary>
        private static JObject Paint(string action,JObject args,int start)
        {
            var keys = new List<string> { "world","x","y","width","height","element","massKg","temperatureK","disease","diseaseCount","backwall" };
            if (action=="sandbox_sprinkle") keys.AddRange(new[] {"seed","density"});
            Only(args,keys.ToArray());
            if (args["backwall"]!=null && args["backwall"].Type!=JTokenType.Boolean) throw new ArgumentException("Expected boolean backwall");
            bool wall = (bool?)args["backwall"] ?? false;
            var element = Material(args);
            bool vacuum = element.id==SimHashes.Vacuum;
            float kg = vacuum ? Number(args,"massKg",0,0,0) : Number(args,"massKg",MIN_MASS,MAX_MASS);
            float k = Number(args,"temperatureK",1,9999,DEFAULT_K);
            int count = Int(args,"diseaseCount",0,100000000,0);
            byte index = byte.MaxValue;
            if (args["disease"]!=null || count>0)
            {
                var disease = Db.Get().Diseases.TryGet(Text(args,"disease"));
                if (disease==null || count==0 || vacuum || wall) throw new ArgumentException("Expected disease and positive count on foreground material");
                index = Db.Get().Diseases.GetIndex(disease.Id);
            }
            if (wall && !element.IsSolid && !vacuum) throw new ArgumentException("Backwall expects solid or Vacuum");
            var cells = Region(start,args,action,wall);
            if (!wall) Protect(cells,false);
            foreach (int c in cells)
                if (wall) SimMessages.SetBackwallData(c,element.idx,kg,k);
                else SimMessages.ReplaceElement(c,element.id,CellEventLogger.Instance.SandBoxTool,kg,k,index,count);
            return JObject.FromObject(new {accepted=cells.Count, cell=start, element=element.id.ToString(), massKg=kg, temperatureK=k, backwall=wall});
        }

        /// <summary>剧情模板可能推进游戏。必须显式确认，并使用原生危险检查及完成回调。</summary>
        private static JObject Story(JObject args,int start)
        {
            Only(args,"world","x","y","storyId","allowSimulation");
            if (args["allowSimulation"]?.Type != JTokenType.Boolean || !(bool)args["allowSimulation"])
                throw new ArgumentException("Story stamp requires allowSimulation=true");
            var id=Text(args,"storyId");
            if (Db.Get().Stories.TryGet(id)?.sandboxStampTemplateId == null) throw new ArgumentException("Unknown sandbox story");
            var tool = Resources.FindObjectsOfTypeAll<SandboxStoryTraitTool>().FirstOrDefault(t => t.gameObject.scene.IsValid());
            if (tool == null) throw new InvalidOperationException("Sandbox story tool unavailable");
            var settings = SandboxToolParameterMenu.instance.settings;
            const string key="SandboxTools.SelectedStory";
            string prior=settings.GetStringSetting(key);
            try
            {
                settings.SetStringSetting(key,id);
                var pos=Grid.CellToPosCCC(start,Grid.SceneLayer.Building);
                string error=tool.GetError(pos,out var story,out var stamp);
                if (error!=null || story?.Id!=id) throw new InvalidOperationException("Story rejected: "+error);
                var cells=stamp.cells.Select(point=>Grid.OffsetCell(start,point.location_x,point.location_y)).ToList();
                foreach (int c in cells) Validate(c,false);
                Protect(cells,true);
                tool.OnLeftClickDown(pos);
                return JObject.FromObject(new {storyId=id, cell=start, requested=true});
            }
            finally { settings.SetStringSetting(key,prior); }
        }
    }
}
