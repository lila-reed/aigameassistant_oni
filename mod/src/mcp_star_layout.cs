using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    // 在独立六角网格中先校验删除，再预留指定坐标，最后分配其余空格。
    internal static class McpStarLayout
    {
        internal const string Tear = "TemporalTear";
        internal const string Teapot = "ArtifactSpacePOI_RussellsTeapot";
        internal const int MaxChanges = 128;
        internal static bool Unique(string id) => id == Tear || id == Teapot;

        private static int Distance((int r,int q) a, (int r,int q) b)
        {
            int r=a.r-b.r, q=a.q-b.q;
            return Math.Max(Math.Abs(r+q), Math.Max(Math.Abs(r),Math.Abs(q)));
        }

        internal static JArray Plan(Dictionary<(int r,int q),string> cells, HashSet<string> planets,
            Dictionary<string,System.Tuple<int,int>> ranges, JArray resources, string warp, int limit, JArray removals=null)
        {
            cells = new Dictionary<(int r,int q),string>(cells);
            if ((resources?.Count ?? 0)+(removals?.Count ?? 0)>MaxChanges)
                throw new ArgumentException("CGM POI limit");
            if (removals!=null)
            foreach(var row in removals)
            {
                var pos=((int)row["r"],(int)row["q"]);
                if (!cells.TryGetValue(pos,out string found) || planets.Contains(found) || found!=(string)row["id"])
                    throw new ArgumentException("CGM POI mismatch");
                cells.Remove(pos);
            }
            foreach(string id in new[]{Tear,Teapot})
                if(cells.Values.Count(x=>x==id)+(resources?.Count(x=>(string)x["id"]==id)??0)>1)
                    throw new ArgumentException("CGM duplicate unique POI: "+id);
            var worlds = cells.Where(pair=>planets.Contains(pair.Value)).ToDictionary(pair=>pair.Value,pair=>pair.Key);
            if (worlds.Count != planets.Count)
                throw new InvalidOperationException("CGM incomplete layout");
            var occupied = new HashSet<(int r,int q)>(cells.Keys);
            var moves = ranges.Keys.Where(id=>{
                int ring=Distance(worlds[id],default);
                return ring<ranges[id].Item1 || ring>ranges[id].Item2;
            }).OrderBy(id=>ranges[id].Item2-ranges[id].Item1).ThenBy(id=>id,StringComparer.Ordinal).ToArray();
            var targets = new List<(string id,bool planet,int index,(int r,int q) anchor,(int r,int q)[] options)>();
            var grid = new List<(int r,int q)>();
            for(int r=-limit;r<=limit;r++)
                for(int q=-limit;q<=limit;q++)
                    if(Distance((r,q),default)<=limit) grid.Add((r,q));
            foreach(string id in moves)
            {
                var original=worlds[id];
                occupied.Remove(original);
                worlds.Remove(id);
                var range=ranges[id];
                var options=grid.Where(p=>Distance(p,default)>=range.Item1 && Distance(p,default)<=range.Item2)
                    .OrderBy(p=>Distance(p,original)).ThenBy(p=>Distance(p,default)).ToArray();
                targets.Add((id,true,-1,default,options));
            }
            if(resources!=null)
            foreach(var index in Enumerable.Range(0,resources.Count).OrderBy(i=>resources[i]["r"]!=null?-1:(int)resources[i]["maxRing"]-(int)resources[i]["minRing"]))
            {
                var request=resources[index];
                (int r,int q) anchor=default;
                if((string)request["near"]=="warp" && (warp==null || !worlds.TryGetValue(warp,out anchor)))
                    throw new InvalidOperationException("CGM warp location missing");
                var options=grid.Where(p=>Distance(p,default)>=(int)request["minRing"] && Distance(p,default)<=(int)request["maxRing"])
                    .OrderBy(p=>Distance(p,anchor)).ThenBy(p=>Distance(p,default)).ToArray();
                if(request["r"]!=null)
                {
                    var exact=((int)request["r"],(int)request["q"]);
                    if(!options.Contains(exact) || occupied.Contains(exact))
                        throw new ArgumentException("CGM POI coordinate unavailable");
                    options=new[]{exact};
                }
                targets.Add(((string)request["id"],false,index,anchor,options));
            }

            // 指定位置优先于可移动星球，避免回溯耗尽预算。
            targets=targets.OrderBy(t=>!t.planet && resources[t.index]["r"]!=null ? 0 : 1).ToList();
            // 回溯处理多个狭窄环带争用同一空格的情况。总预算限制主线程停留时间。
            var result=new JArray();
            int remaining=120000;
            bool Place(int index)
            {
                if(index==targets.Count) return true;
                var target=targets[index];
                foreach(var cell in target.options)
                {
                    if(--remaining<0) return false;
                    if(occupied.Contains(cell) || target.planet && worlds.Values.Any(w=>Distance(cell,w)<2)) continue;
                    occupied.Add(cell);
                    if(target.planet) worlds.Add(target.id,cell);
                    if(Place(index+1))
                    {
                        result.Add(new JObject { ["id"]=target.id, ["planet"]=target.planet, ["index"]=target.index,
                            ["r"]=cell.r, ["q"]=cell.q, ["ring"]=Distance(cell,default), ["distance"]=Distance(cell,target.anchor) });
                        return true;
                    }
                    if(target.planet) worlds.Remove(target.id);
                    occupied.Remove(cell);
                }
                return false;
            }
            if(!Place(0)) throw new InvalidOperationException("CGM no free layout");
            return result;
        }
    }
}
