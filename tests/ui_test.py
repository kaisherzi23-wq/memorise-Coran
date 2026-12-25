"""Tests d'interface (Playwright, Chromium sans écran) avec données simulées et horloge fixée.
Usage : python3 ui_test.py   (depuis n'importe quel dossier)"""
import json, re, asyncio, sys
from playwright.async_api import async_playwright

import os
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..') + '/'
N = 30
WORDS = ['بِسْمِ', 'ٱللَّهِ', 'ٱلرَّحْمَٰنِ', 'ٱلرَّحِيمِ', 'قُلْ', 'هُوَ', 'أَحَدٌ', 'وَلَقَدْ', 'صَرَّفْنَا', 'فِى', 'هَٰذَا', 'ٱلْقُرْءَانِ']
def words_of(n):
    if n == 6:  # passage qui se confond avec le verset 2 : seul le dernier mot change
        return words_of(2)[:5] + ['لِلنَّاسِ']
    return [WORDS[(n * 3 + i) % len(WORDS)] for i in range(6)]
def verses_json():
    out = []
    for n in range(1, N + 1):
        ws = [{"id": n * 100 + p, "position": p, "char_type_name": "word", "text_uthmani": t, "text": t}
              for p, t in enumerate(words_of(n), 1)]
        ws.append({"id": n * 100 + 9, "position": 7, "char_type_name": "end", "text_uthmani": str(n), "text": str(n)})
        out.append({"id": n, "verse_number": n, "verse_key": f"18:{n}", "text_uthmani": ' '.join(words_of(n)), "words": ws})
    return out

FIXED = "2026-12-25T10:00:00+01:00"
INIT = """
(() => {
  const T0 = new Date('%s').getTime(); if(!localStorage.getItem('__real0')) localStorage.setItem('__real0', String(Date.now())); const off = T0 - Number(localStorage.getItem('__real0'));
  const RD = Date; class FD extends RD { constructor(...a){ if(a.length===0) super(RD.now()+off); else super(...a); } static now(){ return RD.now()+off; } }
  window.Date = FD;
  localStorage.setItem('hk.uiMode', JSON.stringify('read'));
  localStorage.setItem('hk.surah', JSON.stringify(18));
  if (!localStorage.getItem('hk.seeded')) {
    localStorage.setItem('hk.seeded','1');
    localStorage.setItem('hk.manual.18', JSON.stringify({1:'m',2:'m',3:'m',4:'m',5:'m',6:'m',7:'l'}));
    localStorage.setItem('hk.parts.18', JSON.stringify([
      {id:1,a:{v:1,p:1},b:{v:2,p:6},status:'mastered',level:2,due:new Date(2026,11,24).getTime(),on:true},
      {id:2,a:{v:3,p:1},b:{v:3,p:6},status:'learning',level:0,due:0,on:true},
      {id:3,a:{v:6,p:1},b:{v:6,p:6},status:'new',level:0,due:0,on:true}]));
    localStorage.setItem('hk.settings', JSON.stringify({mode:'repeat', reps:2, gap:1}));
  }
  if (window.__NOMIC && navigator.mediaDevices) { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied','NotAllowedError')); }
})();
""" % FIXED

results = []
def check(name, cond, info=''):
    results.append((name, bool(cond), info))
    print(('PASS ' if cond else 'FAIL ') + name + ((' — ' + str(info)) if info and not cond else ''))

OFFLINE = {'on': False}
async def route_all(r):
    u = r.request.url
    if OFFLINE['on'] and not u.startswith('http://app/'):
        return await r.abort('internetdisconnected')
    if u.startswith('http://app/'):
        f = u[len('http://app/'):].split('?')[0] or 'index.html'
        try:
            return await r.fulfill(path=SRC + f)
        except Exception:
            return await r.fulfill(status=404, body='')
    if '/chapters' in u and 'verses' not in u and '/info' not in u:
        ch = [{"id": i, "name_simple": "Al-Kahf" if i == 18 else "S%d" % i, "name_arabic": "س", "verses_count": N if i == 18 else 10,
               "revelation_place": "makkah", "translated_name": {"name": "t"}} for i in range(1, 115)]
        return await r.fulfill(json={"chapters": ch})
    if 'audio_files' in u:
        vt = [{"verse_key": f"18:{n}", "timestamp_from": (n-1)*6000, "timestamp_to": n*6000,
               "segments": [[pp, (n-1)*6000+(pp-1)*1000, (n-1)*6000+pp*1000] for pp in range(1, 7)]} for n in range(1, N+1)]
        return await r.fulfill(json={"audio_files": [{"audio_url": "http://app/none.mp3", "verse_timings": vt}]})
    if 'verses/by_chapter' in u:
        return await r.fulfill(json={"verses": verses_json(), "pagination": {"current_page": 1, "next_page": None, "total_pages": 1, "total_records": N, "per_page": 50}})
    if r.request.resource_type in ('media',) or re.search(r'\.(mp3|m4a)', u):
        return await r.fulfill(status=404, body='')
    return await r.fulfill(json={})

async def new_page(b, width=390, height=844, nomic=False, ctx=None):
    ctx = ctx or await b.new_context(viewport={'width': width, 'height': height}, service_workers='block', locale='fr-FR', timezone_id='Europe/Paris')
    init = ('window.__NOMIC=true;' if nomic else '') + INIT
    await ctx.add_init_script(init)
    await ctx.route('**/*', route_all)
    pg = await ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.goto('http://app/index.html'); await pg.wait_for_timeout(2500)
    return ctx, pg, errs

att = "JSON.parse(localStorage.getItem('hk.att')||'[]')"

async def tap_word(pg, v, p):
    await pg.evaluate(f"document.querySelector('.w[data-v=\"{v}\"][data-p=\"{p}\"]').scrollIntoView({{block:'center'}})")
    await pg.click(f'.w[data-v="{v}"][data-p="{p}"]')

async def set_mode(pg, label):
    await pg.click('#info'); await pg.wait_for_timeout(300)
    await pg.click(f'#optMode button:has-text("{label}")'); await pg.click('#setSheet [data-close]'); await pg.wait_for_timeout(200)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx, pg, errs = await new_page(b)
        check('chargement sans erreur JS', not errs, errs[:3])
        check('migration v73 : sauvegarde et base créées', await pg.evaluate("!!localStorage.getItem('hk.bak.engine1') && !!JSON.parse(localStorage.getItem('hk.base')||'{}')['P:18:1.1-2.6']"))
        check('ancienne échéance relue au bon jour', await pg.evaluate("JSON.parse(localStorage.getItem('hk.base'))['P:18:1.1-2.6'].due==='2026-12-24'"))
        check('compteur unifié : ancienne échéance due aujourd’hui', (await pg.inner_text('#dueBadge')).strip() == '1', await pg.inner_text('#dueBadge'))
        check('modes : « Je m’entraîne » et « Je récite seul » présents', await pg.evaluate("(()=>{document.getElementById('info').click();const t=document.getElementById('optMode').innerText;document.querySelector('#setSheet [data-close]').click();return /Je m’entraîne/.test(t)&&/Je récite seul/.test(t)})()"))

        # 03 · test autonome de deux mots : aucune réponse donnée avant la tentative
        await set_mode(pg, 'Je récite seul')
        await tap_word(pg, 8, 2); await tap_word(pg, 8, 3)
        await pg.click('#playBtn'); await pg.wait_for_timeout(400)
        vis = await pg.evaluate("""[...document.querySelectorAll('.w[data-v="8"]')].filter(w=>+w.dataset.p>=2&&+w.dataset.p<=3).map(w=>{const cs=getComputedStyle(w);return cs.webkitTextFillColor+'|'+cs.backgroundColor})""")
        check('03 · sélection de 2 mots : mots invisibles, sans surlignage', all(x.startswith('rgba(0, 0, 0, 0)') and x.endswith('rgba(0, 0, 0, 0)') for x in vis), vis)
        check('03 · aucune amorce audio jouée', await pg.evaluate("document.querySelector('audio')?document.querySelector('audio').paused:true"))
        card = await pg.inner_text('#testIn')
        check('03 · carte « Je récite seul » avec la référence', 'Je récite seul' in card and 'verset 8, mots 2–3' in card, card[:120])
        check('boutons Un indice / J’ai terminé / Arrêter', all(x in card for x in ['Un indice', 'J’ai terminé', 'Arrêter']))

        # 04 · indice puis « Juste » → assistée
        await pg.click('#sHint'); await pg.wait_for_timeout(150)
        check('04 · premier indice = première lettre seulement', await pg.evaluate("document.querySelector('.w[data-v=\"8\"][data-p=\"2\"]').classList.contains('hint1')"))
        await pg.click('#sDone'); await pg.click('[data-vd="ok"]'); await pg.wait_for_timeout(200)
        last = await pg.evaluate(att + ".slice(-1)[0]")
        check('04 · indice puis « Juste » → enregistré « avec aide »', last['verdict'] == 'help' and last['aided'] is True, last)
        check('04 · difficulté ouverte (À retravailler)', 'à retravailler' in (await pg.inner_text('#testIn')).lower())
        await pg.click('#sSkip'); await pg.wait_for_timeout(100); await pg.click('#sPass'); await pg.wait_for_timeout(200)

        # 05 · vérification après coup : l'essai reste autonome
        await tap_word(pg, 9, 1); await tap_word(pg, 9, 6)
        await pg.click('#playBtn'); await pg.wait_for_timeout(200)
        await pg.click('#sDone'); await pg.click('#sShow'); await pg.wait_for_timeout(100)
        await pg.click('[data-vd="ok"]'); await pg.wait_for_timeout(200)
        last = await pg.evaluate(att + ".slice(-1)[0]")
        check('05 · « Voir le texte » après « J’ai terminé » → réussite autonome', last['verdict'] == 'ok' and last['aided'] is False, last)
        check('05 · prochaine révision demain', 'Révision demain' in await pg.inner_text('#testIn'), await pg.inner_text('#testIn'))
        # 01 · « Refaire » le même jour ne repousse pas l'échéance
        for _ in range(3):
            await pg.click('#sAgain'); await pg.wait_for_timeout(100); await pg.click('#sDone'); await pg.click('[data-vd="ok"]'); await pg.wait_for_timeout(150)
        check('01 · quatre réussites le même jour → toujours « demain »', 'Révision demain' in await pg.inner_text('#testIn') and 'ne repousse pas' in await pg.inner_text('#testIn'))
        await pg.click('#sEnd'); await pg.wait_for_timeout(150)

        # 06 · échec avec endroit précisé, fermeture, réouverture
        await tap_word(pg, 4, 1); await tap_word(pg, 4, 6)
        await pg.click('#playBtn'); await pg.wait_for_timeout(150); await pg.click('#sDone'); await pg.click('[data-vd="ko"]'); await pg.wait_for_timeout(150)
        await pg.click('[data-et="word"]'); await pg.wait_for_timeout(100)
        await tap_word(pg, 4, 3); await pg.wait_for_timeout(150)
        last = await pg.evaluate(att + ".slice(-1)[0]")
        check('08 · endroit de l’erreur enregistré (mot 3 du verset 4)', last.get('err') == {'type': 'word', 'at': {'v': 4, 'p': 3}}, last.get('err'))
        check('exercice conseillé proposé, avec « Passer »', 'Reprendre le groupe' in await pg.inner_text('#testIn') and 'Passer' in await pg.inner_text('#testIn'))
        await pg.click('#sPass')
        await pg.reload(); await pg.wait_for_timeout(2500)
        badge = (await pg.inner_text('#dueBadge')).strip()
        await pg.evaluate("document.querySelector('#bar [aria-label*=\"rogression\"], #progBtn')&&0")
        await pg.evaluate("(()=>{const b=[...document.querySelectorAll('button')].find(x=>/progression/i.test(x.getAttribute('aria-label')||''));b&&b.click()})()")
        await pg.wait_for_timeout(400)
        dl = await pg.inner_text('#dueList')
        check('06 · après réouverture : corrections toujours listées', 'verset 4, mot 3' in dl and 'verset 8, mots 2–3' in dl, dl[:300])
        check('06 · et comptées dans le compteur', badge == '3', badge)
        await pg.screenshot(path='/tmp/hk-ui-prog.png')
        await pg.evaluate("document.getElementById('levels').scrollIntoView()"); await pg.screenshot(path='/tmp/hk-ui-levels.png')
        lv = await pg.inner_text('#levels')
        check('08 · « Où j’en suis vraiment » : déclaré gardé, à retravailler visible', 'Déclaré par cœur' in lv and 'À retravailler' in lv)
        check('08 · le verset 4 reste « par cœur » sur la carte', await pg.evaluate("document.querySelector('#grid .cell:nth-child(4)').dataset.st==='m'"))

        # 07 · correction le même jour → contrôle demain
        await pg.click('#dueList .review:has-text("verset 4, mot 3") button'); await pg.wait_for_timeout(500)
        await pg.click('#sDone'); await pg.click('[data-vd="ok"]'); await pg.wait_for_timeout(200)
        check('07 · corrigé le même jour → contrôle demain, sans saut de niveau', 'contrôle autonome est prévu demain' in await pg.inner_text('#testIn'), await pg.inner_text('#testIn'))
        await pg.click('#sEnd')

        # 09 · liaison
        await tap_word(pg, 10, 1); await tap_word(pg, 11, 6)
        await pg.click('#playBtn'); await pg.wait_for_timeout(150); await pg.click('#sDone'); await pg.click('[data-vd="ko"]'); await pg.wait_for_timeout(100)
        await pg.click('[data-et="transition"]'); await tap_word(pg, 11, 1); await pg.wait_for_timeout(150)
        check('09 · liaison échouée → exercice de liaison proposé', 'Exercice de liaison' in await pg.inner_text('#testIn'))
        await pg.click('#sDo'); await pg.wait_for_timeout(300)
        card = await pg.inner_text('#testIn')
        check('09 · exercice de rabt ciblé (fin du v. 10 → début du v. 11)', 'Liaison' in card and 'Verset 10 → 11' in card, card[:150])
        await pg.click('#sStop'); await pg.wait_for_timeout(150)

        # 10 · morceaux disjoints
        await set_mode(pg, 'Enchaîner')
        await pg.click('#playBtn'); await pg.wait_for_timeout(300)
        card = await pg.inner_text('#testIn')
        check('10 · morceaux non contigus → choix explicite', 'Inclure les intervalles' in card and 'Morceaux sélectionnés seulement' in card, card[:120])
        await pg.click('#cgOnly'); await pg.wait_for_timeout(200)

        # 17 · passages similaires
        await set_mode(pg, 'Répéter')
        await pg.click('.num[data-verse="2"]'); await pg.click('#vpop [data-a="mut"]'); await pg.wait_for_timeout(100)
        await pg.click('.num[data-verse="6"]'); await pg.click('#vpop [data-a="mut"]'); await pg.wait_for_timeout(400)
        await pg.screenshot(path='/tmp/hk-ui-mut.png')
        mb = await pg.inner_html('#mutBody')
        check('17 · comparaison : références correctes', 'Al-Kahf, verset 2' in mb and 'Al-Kahf, verset 6' in mb, mb[:200])
        src2 = ' '.join(words_of(2)); src6 = ' '.join(words_of(6))
        txt = await pg.inner_text('#mutBody')
        check('17 · texte source intact (signes conservés)', src2 in txt and src6 in txt)
        check('17 · différences surlignées (seulement le mot qui change)', mb.count('<mark>') == 2, mb.count('<mark>'))
        await pg.click('[data-mt]'); await pg.wait_for_timeout(100); await pg.click('#mtDone'); await pg.click('#mutBody [data-vd="hes"]'); await pg.wait_for_timeout(100)
        await pg.click('#mtDone'); await pg.click('#mutBody [data-vd="ok"]'); await pg.wait_for_timeout(150)
        modes = await pg.evaluate(att + ".filter(e=>e.mode==='mutash').length")
        check('17 · test alterné : deux évaluations enregistrées', modes == 2, modes)
        await pg.click('#mutSheet [data-close]')

        # 15 · séance du jour
        await pg.evaluate("(()=>{const b=[...document.querySelectorAll('button')].find(x=>/progression/i.test(x.getAttribute('aria-label')||''));b&&b.click()})()")
        await pg.wait_for_timeout(300); await pg.click('#sessOpen'); await pg.wait_for_timeout(400)
        await pg.screenshot(path='/tmp/hk-ui-sess.png')
        sb = await pg.inner_text('#sessBody')
        check('15 · séance du jour : programme avec raisons et durées', 'Sabaqi' in sb and 'min' in sb and 'Commencer' in sb, sb[:300])
        await pg.click('#sessMin [data-m="10"]'); await pg.wait_for_timeout(200)
        tot = await pg.evaluate("[...document.querySelectorAll('#sessBody .est')].reduce((t,x)=>t+parseInt(x.textContent.replace(/\\D/g,'')),0)")
        check('15 · 10 minutes : programme réaliste', tot <= 12, tot)
        await pg.click('#sessSheet [data-close]')

        # 16 · réglage adaptatif activé puis désactivé
        before = await pg.evaluate("localStorage.getItem('hk.att')")
        await pg.click('#info'); await pg.wait_for_timeout(200)
        await pg.click('#optSched button:has-text("Adaptatif")'); await pg.wait_for_timeout(100)
        note = await pg.inner_text('#schedNote')
        await pg.click('#optSched button:has-text("Grille")'); await pg.wait_for_timeout(100)
        check('16 · adaptatif → référence : journal intact', before == await pg.evaluate("localStorage.getItem('hk.att')") and 'Expérimental' in note)
        await pg.click('#setSheet [data-close]')
        check('aucune erreur JS pendant le parcours', not errs, errs[:3])
        await ctx.close()

        # 18 · hors ligne, micro refusé, petit écran
        ctx, pg, errs = await new_page(b, width=320, height=640, nomic=True)
        OFFLINE['on'] = True  # l'app (servie par le cache) n'atteint plus quran.com
        await pg.reload(); await pg.wait_for_timeout(2500)
        check('18 · hors ligne : le texte s’affiche (cache local)', await pg.evaluate("document.querySelectorAll('#text .w').length") > 100)
        await set_mode(pg, 'Je récite seul')
        await tap_word(pg, 5, 1); await tap_word(pg, 5, 6)
        await pg.click('#playBtn'); await pg.wait_for_timeout(200)
        await pg.click('#sRec'); await pg.wait_for_timeout(400)
        check('18 · micro refusé : la tentative continue', await pg.is_visible('#sDone'))
        over = await pg.evaluate("document.documentElement.scrollWidth>window.innerWidth+1")
        check('18 · 320 px : pas de défilement horizontal', not over)
        small = await pg.evaluate("[...document.querySelectorAll('#testIn button')].filter(b=>b.offsetParent).map(b=>{const r=b.getBoundingClientRect();return [b.textContent.trim().slice(0,20),Math.round(r.height),Math.round(r.right)]})")
        check('18 · boutons d’au moins 36 px de haut et dans l’écran', all(h >= 36 and r <= 321 for _, h, r in small), small)
        await pg.click('#sDone'); await pg.wait_for_timeout(100)
        await pg.screenshot(path='/tmp/hk-ui-solo-320.png')
        await pg.click('[data-vd="ok"]'); await pg.wait_for_timeout(150)
        check('18 · hors ligne : évaluation enregistrée', await pg.evaluate(att + ".slice(-1)[0].verdict") == 'ok')
        rtl = await pg.evaluate("getComputedStyle(document.getElementById('text')).direction")
        check('18 · texte arabe de droite à gauche', rtl == 'rtl')
        check('aucune erreur JS (hors ligne)', not errs, errs[:3])
        await ctx.close(); await b.close()
    bad = [r for r in results if not r[1]]
    print('\n%d tests, %d réussis, %d échoués' % (len(results), len(results) - len(bad), len(bad)))
    sys.exit(1 if bad else 0)

if __name__ == '__main__':
    asyncio.run(main())
