import json,re,collections,hashlib
A=json.load(open('/tmp/ux.json')); L=json.load(open('/tmp/uxl.json'))
S=[ # code, screen, who, functions
('LOG','Login','Everyone',['app.js:renderLogin contactHTML','api.js:login client MSG tr isAuthErr']),
('PIN','Password and PIN','Everyone',['app.js:openForgot openPassword afterLogin','api.js:changePassword']),
('NAV','Header, menu, install banner','Everyone',['nav.js:*','index.html:*','app.js:hrTabs drawNav renderHR renderMain REQ_TABS ADMIN_SECS homeTab startApp logout ROLE_LABEL']),
('BEL','Notifications and To-do','Everyone',['notif.js:*','app.js:todoCards renderInbox goNotif openNotice bellCount pollCounts']),
('NEW','Create request','Stores, Marketing, Audit, Project Team, Admin',['app.js:renderNew storePickerHTML initStorePicker drawPicked drawList toggle renderUrgent readiness renderSummary renderDup reviewSubmit showSuccess reasonChips durationText shiftLabel Calendar render stepperHTML monthLabel dowDm draw paint quick setDay groupBrands miss refresh']),
('LST','Request cards and details','Requesters and HR',['app.js:renderList cardHTML stateBadge STATE_LABEL rowView bindCardActions ftChipHTML useRowHTML useTableHTML ftListHTML openFT bindFT openDetail reasonPrompt openReduce updateMsg cancelAll loadList']),
('APR','Approve and all requests','HRBP, Manager, Admin, TA',['app.js:decide renderHRRequests loadHR']),
('ASG','Assign people (Ca cần xếp)','TA, TA Lead, Manager, Admin',['app.js:loadTA shiftStats drawTA modeSegHTML bindModeSeg openSlots span whyNot hoursBarsHTML slotRowHTML candListHTML candListHTML2 drawSelBar pickPersonFor reviewAssign saveMany assignResultHTML drawPersonMode taCardHTML openTAShift']),
('BKD','Backdate (Nhập bù)','HRBP, Admin',['app.js:renderBackdate read']),
('SPJ','Sale Project','HRBP, Manager, Admin',['app.js:loadSP renderSPPage editSP adEvents']),
('DSH','Dashboard','HR roles',['app.js:renderDashPage loadDash aggregate drawDash PRESETS presetRange brandLabel hoursSplit','att.js:loadDash dashCard bindDash']),
('ADM','Admin','Admin',['app.js:loadAdmin renderAdmin resetUser adUsers parseBulk bulkImport adResp adMkt adReasons adSettings adSync SETTING_HELP TYPE_LABEL REGION_LABEL VBRANDS VBRAND_LABEL ROLE_ALIASES form mkRow bulkStores drawResets forceSync','api.js:forceSync']),
('TMS','Timesheet (Chấm công)','TA, stores, HRBP',['att.js:*']),
('PAY','Hours, payroll, pay settings','C&B, HRBP, Manager, Admin',['att.js:renderPeople renderPayroll exportCycle loadAdmin renderAdmin adSettings adRates rateModal adMult adCycles cycleModal adMachines adMalls SETTING']),
('GEN','Shared','Everyone',['app.js:*','api.js:*'])]
def scr(x):
    if x['file']=='database':
        f=x['fn']; return ('SYT','Messages from the timesheet system','Whoever does the action') if re.search(r'att|pay_|holiday|cycle|machine|mall|mult|rate',f) else ('SYS','Messages from the system','Whoever does the action')
    exact=None;wild=None
    for c,n,w,fs in S:
        for f in fs:
            a,b=f.split(':',1)
            if a!=x['file']: continue
            if x['fn'] in b.split(): exact=(c,n,w)
            elif b=='*' and not wild: wild=(c,n,w)
    return exact or wild or ('GEN','Shared','Everyone')
def num(t):
    names=[];
    def r(m): names.append(m.group(1)); return '{%d}'%len(names)
    return re.sub(r'\{([^{}]*)\}',r,t),names
live={(x['type'],num(re.sub(r'<i>\s*</i>','',x['text']).strip())[0]) for x in L}
SK=re.compile(r'^[\w.+-]+@[\w.-]+$|^@|https?://\S+$')
G=collections.OrderedDict()
for x in A:
    if x['fn']=='adEvents': continue
    t,names=num(re.sub(r'<i>\s*</i>','',x['text']).strip())
    if SK.match(t) or re.fullmatch(r'[\W\d_{}]*',re.sub(r'<[^>]+>','',t)): continue
    k=(x['type'],t); g=G.setdefault(k,{'s':[], 'n':0,'names':names,'where':[]}); s=scr(x); g['n']+=1
    if s not in g['s']: g['s'].append(s)
    w=x['file'].replace('.js','').replace('.html','')+' ▸ '+x['fn']
    if w not in g['where']: g['where'].append(w)
order={c:i for i,(c,*_) in enumerate(S)}; order.update(SYS=20,SYT=21)
rows=[]
for (ty,t),g in G.items():
    s=g['s'][0] if len(g['s'])==1 else ('GEN','Shared','Everyone'); 
    note=('Used on: '+', '.join(dict.fromkeys(z[1] for z in g['s']))) if len(g['s'])>1 else ''
    rows.append([s[0],s[1],s[2],ty,t,'Live' if (ty,t) in live else 'Phase 2',g['n'],note,g['where'],hashlib.sha1((ty+'|'+t).encode()).hexdigest()[:8]])
rows.sort(key=lambda r:order[r[0]]); c=collections.Counter()
for r in rows: c[r[0]]+=1; r.insert(0,f"{r[0]}-{c[r[0]]:03d}")
json.dump(rows,open('/tmp/rows.json','w'),ensure_ascii=False)
print(len(rows),c,collections.Counter(r[6] for r in rows)); print(sum(len(r[5].encode()) for r in rows))
gen=[r for r in rows if r[1]=='GEN']; print([ (r[5][:30],r[8][:40],r[9][0]) for r in gen[:60]])
