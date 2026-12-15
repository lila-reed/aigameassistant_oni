using System;
using System.Collections.Generic;
using System.Linq;
using System.Globalization;
using Newtonsoft.Json.Linq;
using UnityEngine;
using Button = UnityEngine.UI.Button;
using Image = UnityEngine.UI.Image;
using InputField = UnityEngine.UI.InputField;

namespace Lila.OniMcp
{
    /// <summary>存档坐标只定位和讨论，不会提交施工、切换世界或向蓝图写入内容。</summary>
    public sealed partial class ChatWindow
    {
        /// <summary>区域入口及本页可点击引用。键由消息编号和第几个引用组成。</summary>
        private Button rangeLauncher;
        private readonly Dictionary<string,Button> rangeLinks = new Dictionary<string,Button>();
        /// <summary>玩家可编辑的原始引用。修改后立即撤下旧高亮。</summary>
        private InputField rangeCode;
        private const string RANGE_QUESTION="请只依据框内现场数据判断这里的功能，说明证据、风险和仍需核实之处。";

        /// <summary>不同消息可重复指向同一个位置。正文始终按原文显示。</summary>
        private float RangeLinks(RectTransform content, float y, JToken row)
        {
            int index=0;
            foreach (var area in MapRange.Find((string)row["text"]).GroupBy(a=>a.Code).Select(g=>g.First()))
            {
                var button=MakeButton(content,"查看区域    "+area.Bounds,14,(int)y,340,31,TOOLBAR,()=>OpenRange(area));
                rangeLinks[(string)row["id"]+"/"+index++]=button;
                y+=38;
            }
            return y;
        }

        /// <summary>聊天引用和手工输入使用同一定位、校验、回信流程。</summary>
        private void OpenRange(MapRange initial=null, string replayKey=null)
        {
            if (canvasMap!=null) return;
            editorWorld=ClusterManager.Instance.activeWorldId;
            OpenMap("Lila.MapRange",374);
            canvasMap.Mode="range";
            canvasMap.Commit=(a,b)=>SafeEdit(()=>{
                ClearRange();
                var low=Vector2Int.Min(a,b);
                var high=Vector2Int.Max(a,b);
                var area=new MapRange(Mod.Bridge.identity.SaveId,editorWorld,low.x,low.y,high.x,high.y);
                rangeCode.text=area.Code;
                Highlight(area,false);
            });
            Box(sidebar,"Header",0,0,EDIT_WIDTH,48,DARK);
            Box(sidebar,"Accent",0,0,5,48,ACCENT);
            TextAt(sidebar,replayKey==null?"讨论区域":"复盘区域",21,16,0,145,48,Color.white);
            Control("side","换边",202,8,58,()=>{ atRight=!atRight; CheckEditorWorld(); });
            Control("close","返回",267,8,65,CloseBlueprint);
            TextAt(sidebar,"拖选地图，或粘贴控制台的区域码",16,14,55,318,28,Color.white);
            rangeCode=EditorInput("ONI1[…]",88,73,false);
            rangeCode.characterLimit=McpChat.MAX_TEXT;
            hint=TextAt(sidebar,"",15,14,253,318,110,MUTED,TextAnchor.UpperLeft);
            rangeCode.onValueChanged.AddListener(_=>ClearRange());
            Control("focus","定位区域",14,171,100,()=>Highlight(ReadRange(),true));
            Control("copy","复制区域码",121,171,105,()=>{
                GUIUtility.systemCopyBuffer=ReadRange().Code;
                hint.text="已复制区域码，可在控制台粘贴。";
            });
            if (replayKey!=null)
            {
                string label = replayKey=="area" ? "使用此区域" : "开始记录 · "+AreaNames[Array.IndexOf(AreaKeys,replayKey)];
                Control("apply",label,14,212,318,()=>ApplyReplayArea(replayKey));
                blueprintButtons["apply"].targetGraphic.color=ACCENT;
                ClearRange();
                if (initial!=null) {
                    rangeCode.text=initial.Code;
                    SafeEdit(()=>Highlight(initial,false));
                }
                return;
            }
            Control("append","插入回复",233,171,99,()=>{
                string text=(input.text+" "+ReadRange().Code).Trim();
                if(text.Length>McpChat.MAX_TEXT) throw new ArgumentException("回复太长，请缩短原文。");
                CloseBlueprint();
                input.text=text;
                input.ActivateInputField();
            });
            Control("ask","发送区域提问",14,212,318,()=>{
                string text=RANGE_QUESTION+" "+ReadRange().Code;
                Mod.Bridge.Send("game",text);
                CloseBlueprint();
                Render();
            });
            blueprintButtons["ask"].targetGraphic.color=ACCENT;
            ClearRange();
            if (initial!=null)
            {
                rangeCode.text=initial.Code;
                SafeEdit(()=>Highlight(initial,true));
            }
        }

        /// <summary>修改原文后不能把旧的框当成新位置。</summary>
        private void ClearRange()
        {
            canvasMap.Selection=null;
            canvasMap.Refresh();
            hint.text=blueprintButtons.ContainsKey("apply")
                ? "左键框选，滚轮缩放，中键平移。每边最多 16 格，多图层合计最多 64 格。返回可取消。"
                : "左键框选，滚轮缩放，中键移动。每边最多 64 格。\n发送提问会请助手判断框内用途。请在控制台开启接收或手动委托。自定义问题用“插入回复”。";
        }

        /// <summary>允许从聊天粘贴一条含区域码的消息。多处引用必须明确选择。</summary>
        private MapRange ReadRange()
        {
            var areas=MapRange.Find(rangeCode.text).Take(2).ToList();
            if (areas.Count!=1) throw new ArgumentException("请提供一个有效的 ONI1 区域码。");
            ValidateArea(areas[0]);
            return areas[0];
        }

        /// <summary>每次发送或定位前重新核对归属、边界与可见性。</summary>
        private void ValidateArea(MapRange area)
        {
            if(area.Save!=Mod.Bridge.identity.SaveId) throw new ArgumentException("此区域属于其他存档。");
            if(area.World!=editorWorld) throw new ArgumentException("请先切换到世界 "+area.World+"。");
            for(int y=area.Y;y<=area.Top;y++)
                for(int x=area.X;x<=area.Right;x++)
                    if(!Visible(x,y)) throw new ArgumentException("区域超出当前世界或包含未揭示格。");
        }

        /// <summary>留出侧栏空间，直接观察地图原貌，不修改游戏速度或选择对象。</summary>
        private void Highlight(MapRange area,bool focus)
        {
            ValidateArea(area);
            var box=new RectInt(area.X,area.Y,area.Right-area.X+1,area.Top-area.Y+1);
            if (focus)
            {
                var camera=CameraController.Instance;
                float panel=Mathf.Min(0.45f,(EDIT_WIDTH*sidebar.localScale.x+24)/Mathf.Max(1,background.rect.width));
                float aspect=(float)Screen.width/Screen.height;
                float zoom=Mathf.Clamp(Mathf.Max(box.height+3,(box.width+3)/(aspect*(1-panel)))*0.5f,4f,60f);
                var center=box.center;
                camera.SetTargetPos(new Vector3(center.x+(atRight?1:-1)*panel*zoom*aspect,center.y,camera.transform.position.z),zoom,false);
            }
            canvasMap.Selection=box;
            canvasMap.Refresh();
            if (blueprintButtons.ContainsKey("apply"))
            {
                hint.text=area.Bounds+"    "+box.width+" × "+box.height+" 格\n每层占 "+box.width*box.height+" 格。每边最多 16 格，多图层合计最多 64 格。";
                return;
            }
            hint.text=area.Bounds+"    "+box.width+" × "+box.height+" 格\n左下至右上，含两端。可插入回复后补充问题，或直接发送用途提问。请在控制台开启接收或手动委托。";
        }

        /// <summary>定位测试后恢复原始浮点视角。只允许当前世界可见位置。</summary>
        private static JObject RestoreTestView(string view)
        {
            var parts=view.Split(',');
            float Read(int i)
            {
                if (parts.Length!=3 || !float.TryParse(parts[i],NumberStyles.Float,CultureInfo.InvariantCulture,out float value)
                    || float.IsNaN(value) || float.IsInfinity(value)) throw new ArgumentException("Expected view x,y,zoom");
                return value;
            }
            float x=Read(0),y=Read(1),zoom=Read(2);
            if(window!=null || zoom<2 || zoom>60 || x<0 || y<0 || x>=Grid.WidthInCells || y>=Grid.HeightInCells)
                throw new ArgumentException("Close chat and check view bounds");
            int cell=Grid.XYToCell((int)x,(int)y);
            if(!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell]!=ClusterManager.Instance.activeWorldId || !Grid.IsVisible(cell))
                throw new ArgumentException("View outside current world");
            var camera=CameraController.Instance;
            camera.SetTargetPos(new Vector3(x,y,camera.transform.position.z),zoom,false);
            return new JObject {["restoring"]=true};
        }

        /// <summary>沿用暂停沙盒会话限制。仅读取测试提供的位置，不触及系统剪贴板和未发消息。</summary>
        private static JObject TestRange(string op,JObject args)
        {
            if (op=="rangeRestore") return RestoreTestView(McpInput.Text(args,"text"));
            if (op=="rangeOpen" || op=="rangeLink")
            {
                if(launcher==null || window?.canvasMap!=null) throw new InvalidOperationException("Close editor first");
                launcher.onClick.Invoke();
                window?.ShowPage("chat");
                if(window==null || window.settings.gameObject.activeSelf || window.history.gameObject.activeSelf)
                    throw new InvalidOperationException("Chat not ready");
                window.Render();
                if(op=="rangeOpen") window.rangeLauncher.onClick.Invoke();
                else window.rangeLinks[McpInput.Text(args,"key")].onClick.Invoke();
            }
            var w=window;
            if(w?.canvasMap==null || w.canvasMap.Mode!="range" || w.editorWorld!=ClusterManager.Instance.activeWorldId)
                throw new InvalidOperationException("Open range first");
            if(op=="rangeInput")
            {
                w.rangeCode.text=McpInput.Text(args,"text");
                w.blueprintButtons["focus"].onClick.Invoke();
            }
            else if(op=="rangeDrag") w.TestDrag(args,false);
            else if(op=="rangeAsk" || op=="rangeApply" || op=="rangeClose")
            {
                w.blueprintButtons[op=="rangeApply"?"apply":op=="rangeAsk"?"ask":"close"].onClick.Invoke();
                if (w.canvasMap==null) return new JObject {["open"]=false};
            }
            else if(op!="rangeOpen" && op!="rangeLink" && op!="rangeState") throw new ArgumentException("Unknown range operation");
            var box=w.canvasMap.Selection;
            return JObject.FromObject(new {open=true, message=w.hint.text,
                code=box.HasValue?w.ReadRange().Code:null, width=box?.width,height=box?.height});
        }
    }
}
