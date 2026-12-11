const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
let picture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=", "base64");
let photoURL = "data:image/png;base64," + picture.toString("base64");
const js = fs.readFileSync(process.env.EVE_PANEL_JS || path.join(__dirname,"../frontend/chat-panel.js"));

test("mobile panel uses the HA API, shows queued messages, and allows own direct input", async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]});
  const requests = [];
  let release, joined;
  const server = http.createServer((req,res)=>{
    const json = x=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(x));
    if(req.url==="/panel.js") return res.writeHead(200,{"Content-Type":"application/javascript"}).end(js);
    if(req.url==="/api") {
      let raw="";req.on("data",c=>raw+=c);
      req.on("end",()=>{
        const msg=JSON.parse(raw);
        requests.push(msg);
        if (msg.action==="list") return json({conversations:[{id:"samChat",title:"Meine Recherche"}],busy:true,images_supported:true});
        if (msg.action==="read") return json({messages:[
          {role:"user",content:"Hi EVE!"},
          {role:"assistant",content:"Hi Stefan! 👋 Was kann ich für dich tun?"}
        ],turn:null,busy:true});
        if (msg.action==="send" && msg.turn_id) {
          joined=msg;
          return json({joined:true,turn_id:"self",conversation_id:"samChat",status:"running",version:2});
        }
        if (msg.action==="send") return json({joined:false,turn_id:"self",conversation_id:"samChat",
                                             status:"queued",cancellable:true,version:1,input:msg.text,image_count:msg.images.length});
        if (msg.action==="status" && msg.version===1) {
          release=()=>json({turn_id:"self",conversation_id:"samChat",status:"running",cancellable:true,version:2});
          return;
        }
        if (msg.action==="status") { setTimeout(()=>{if(!res.destroyed)json({turn_id:"self",status:"running",version:2,cancellable:true});},200); return; }
        json({});
      });
      return;
    }
    res.writeHead(200,{"Content-Type":"text/html"}).end(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}</style><script type=module>
      import "/panel.js";
      const pane = document.createElement("eve-agent-chat-panel");
      document.body.append(pane);
      pane.hass={user:{id:"HA_ACCOUNT"},callApi: async (method,path,data)=>{
        if(path!=="eve_agent/chat") throw Error(path);
        const r=await fetch("/api",{method,body:JSON.stringify(data)});return r.json();
      }};
      pane.panel={config:{entry_id:"activeIntegration"}};
    </script>`);
  });
  try {
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto("http://127.0.0.1:"+server.address().port);
    await page.getByText("EVE arbeitet bereits.",{exact:true}).waitFor();
    if (process.env.PREVIEW_FILE) {
      photoURL = await page.evaluate(() => {
        const c = document.createElement("canvas"); c.width=420; c.height=208;
        const x=c.getContext("2d"),sky=x.createLinearGradient(0,0,0,208);
        sky.addColorStop(0,"#153a65"); sky.addColorStop(1,"#e59b79");
        x.fillStyle=sky; x.fillRect(0,0,420,208);
        x.fillStyle="#ffd694"; x.beginPath(); x.arc(323,68,31,0,2*Math.PI); x.fill();
        for(const [color,y,peaks] of [["#355c76",145,[0,75,124,80,219,66,286,113,420,68]],["#224655",172,[0,120,105,73,202,145,295,110,420,117]],["#123243",208,[0,183,120,161,205,185,305,153,420,160]]]){
          x.fillStyle=color; x.beginPath(); x.moveTo(0,y);
          for(let i=0;i<peaks.length;i+=2)x.lineTo(peaks[i],peaks[i+1]);
          x.lineTo(420,y);x.lineTo(420,208);x.lineTo(0,208);x.fill();
        }
        return c.toDataURL("image/png");
      });
      picture=Buffer.from(photoURL.split(",")[1],"base64");
    }
    await page.locator("#attach").click();
    const chooser=page.waitForEvent("filechooser");
    await page.getByRole("button",{name:"Fotos auswählen"}).click();
    await (await chooser).setFiles({name:"foto.png",mimeType:"image/png",buffer:picture});
    await page.locator("#photos img").waitFor();
    await page.locator("#draft").fill("Was ist auf dem Bild?");
    await page.getByRole("button",{name:"Senden",exact:true}).click();
    await page.locator(".message-meta").filter({hasText:"Vorgemerkt"}).waitFor();
    await page.locator("article.user").filter({hasText:"Was ist auf dem Bild?"}).locator("img").waitFor();
    assert.equal(await page.locator("#typing").isVisible(),false);
    assert.deepEqual(requests.find(x=>x.action==="send").images,[photoURL]);
    assert.equal(await page.locator("#direct").isVisible(),false);
    for(let i=0;!release&&i<100;i++)await new Promise(r=>setTimeout(r,10));
    assert.ok(release);release();
    await page.locator("#typing").waitFor();
    assert.equal(await page.locator("#typing i").first().evaluate(n=>getComputedStyle(n).animationName),"eve-ha-pulse");
    await page.emulateMedia({reducedMotion:"reduce"});
    assert.equal(await page.locator("#typing i").first().evaluate(n=>getComputedStyle(n).animationName),"none");
    await page.emulateMedia({reducedMotion:"no-preference"});
    if (process.env.PREVIEW_FILE) await page.screenshot({path:process.env.PREVIEW_FILE});
    await page.locator("#draft").fill("Nachtrag");
    await page.getByRole("button",{name:"Jetzt senden"}).click();
    await page.locator("article.user").filter({hasText:"Nachtrag"}).waitFor();
    assert.equal(joined.turn_id,"self");
    assert.equal(joined.conversation_id,"samChat");
    assert.ok(requests.every(x=>x.entry_id==="activeIntegration"&&!x.user_id&&!x.token));
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
});
