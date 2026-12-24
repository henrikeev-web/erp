#!/usr/bin/env bash
# Regressão de segurança ponta a ponta: banco descartável + servidor real (precisa de `next build` feito e do
# container erp-dev-db). Uso: bash scripts/e2e-security.sh   (apaga o banco de teste ao final)
set -u
cd "$(dirname "$0")/.."
DB=erp_sec_test; PORT=3998; B=http://localhost:$PORT; J=$(mktemp); FAILS=0
export DATABASE_URL=postgresql://postgres:dev@localhost:5433/$DB
psql_() { docker exec erp-dev-db psql -U postgres -d "$1" -tAq -c "$2"; }
ok(){ if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (got '$2' want '$3')"; FAILS=$((FAILS+1)); fi; }
cleanup(){ for P in $PORT 3997 3996; do kill $(ss -ltnp | grep ":$P" | grep -o 'pid=[0-9]*' | cut -d= -f2) 2>/dev/null; done; psql_ postgres "drop database if exists $DB" >/dev/null 2>&1; rm -f "$J" certs/SENTINELA.txt public/uploads/products/{legit,shared}.webp; }
trap cleanup EXIT
psql_ postgres "drop database if exists $DB" >/dev/null; psql_ postgres "create database $DB" >/dev/null
# banco novo e vazio: `db push` simples basta (sem --accept-data-loss)
npx prisma db push >/dev/null 2>&1 || { echo 'FALHA: prisma db push'; exit 99; }
npx tsx prisma/seed.ts >/dev/null 2>&1 || { echo 'FALHA: seed'; exit 99; }
psql_ $DB 'update "StockItem" set quantity=500'
(env WHATSAPP_API_KEY=chave-de-teste-123 NEXTAUTH_URL=$B NEXTAUTH_SECRET=teste BASE_DOMAIN= AUTH_HOST= COOKIE_DOMAIN= nohup npx next start -H 127.0.0.1 -p $PORT >/dev/null 2>&1 &)
for i in $(seq 1 30); do curl -s -o /dev/null $B/api/unit && break; sleep 1; done

echo "== pagamento (InfinitePay simulada)"; npx tsx scripts/test-payment-e2e.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|FALHA" | grep -v "^ok" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))
psql_ $DB 'update "StockItem" set quantity=500; delete from "Order"'
echo "== checkout: opções de pagamento e ida direta ao pagamento (navegador)"
docker run --rm --ipc=host --network host -v "$PWD":/work:ro -w /work -e BASE=$B mcr.microsoft.com/playwright:v1.60.0-noble npx tsx scripts/test-checkout-pagamento-ui.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|FALHA" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))
psql_ $DB "update \"Unit\" set \"infinitepayHandle\"=null"

echo "== vazamento no checkout"
psql_ $DB "update \"Customer\" set cpf='123.456.789-00', notes='CLIENTE VIP interno', email='vitima@x.com', \"passwordHash\"='\$2a\$10\$HASHSECRETO' where id=(select id from \"Customer\" where type='RETAIL' and \"unitId\"=(select id from \"Unit\" where slug='matriz') limit 1)"
PHONE=$(psql_ $DB "select phone from \"Customer\" where cpf='123.456.789-00'"); [ -n "$PHONE" ] || { echo 'FALHA: preparação do cliente de teste'; exit 99; }; PID=$(psql_ $DB "select id from \"Product\" where active and kind='SIMPLE' limit 1")
R=$(curl -s -X POST $B/api/checkout -H 'content-type: application/json' -d "{\"customer\":{\"name\":\"Atacante\",\"phone\":\"$PHONE\"},\"type\":\"PICKUP\",\"paymentMethod\":\"PIX\",\"items\":[{\"productId\":\"$PID\",\"quantity\":1}]}")
for s in HASHSECRETO 123.456.789 "CLIENTE VIP" vitima@x.com passwordHash googleId; do ok "resposta não contém $s" "$(echo "$R" | grep -c "$s")" 0; done
ok "pedido criado" "$(echo "$R" | grep -c '"number"')" 1

echo "== sessão admin"
CSRF=$(curl -s -c $J $B/api/auth/csrf | python3 -I -c "import json,sys;print(json.load(sys.stdin)['csrfToken'])")
curl -s -b $J -c $J -o /dev/null -X POST $B/api/auth/callback/credentials -d "csrfToken=$CSRF&email=admin@banguelas.com.br&password=admin123&json=true"
ok "login admin" "$(curl -s -b $J $B/api/auth/session | grep -c ADMIN)" 1

echo "== agenda de produção (painel e site)"; BASE=$B npx tsx scripts/test-agenda-producao.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|FALHA" | grep -v "^ok" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))
echo "== path traversal / uploads"
mkdir -p public/uploads/products; echo x > certs/SENTINELA.txt
for u in "/uploads/../../certs/SENTINELA.txt" "/uploads/products/../x.webp" "javascript:alert(1)"; do
  ok "POST imagem recusa $u" "$(curl -s -b $J -o /dev/null -w '%{http_code}' -X POST $B/api/produtos/$PID/imagens -H 'content-type: application/json' -d "{\"url\":\"$u\"}")" 400; done
psql_ $DB "insert into \"ProductImage\"(id,\"productId\",url,\"isMain\",\"order\") values ('evil1','$PID','/uploads/../../certs/SENTINELA.txt',false,0)"
curl -s -b $J -o /dev/null -X DELETE $B/api/produtos/$PID/imagens/evil1
ok "DELETE com url maliciosa preserva arquivo fora de uploads" "$(test -f certs/SENTINELA.txt && echo existe)" existe
echo i > public/uploads/products/legit.webp; echo i > public/uploads/products/shared.webp
OTHER=$(psql_ $DB "select id from \"Product\" where id<>'$PID' limit 1")
psql_ $DB "insert into \"ProductImage\"(id,\"productId\",url,\"isMain\",\"order\") values ('l1','$PID','/uploads/products/legit.webp',false,0),('s1','$PID','/uploads/products/shared.webp',false,0),('s2','$OTHER','/uploads/products/shared.webp',false,0)"
curl -s -b $J -o /dev/null -X DELETE $B/api/produtos/$PID/imagens/l1; curl -s -b $J -o /dev/null -X DELETE $B/api/produtos/$PID/imagens/s1
ok "DELETE apaga upload sem outras referências" "$(test -f public/uploads/products/legit.webp && echo existe || echo apagado)" apagado
ok "DELETE preserva arquivo usado por outro produto" "$(test -f public/uploads/products/shared.webp && echo existe || echo apagado)" existe
ok "PATCH imagem recusa url traversal" "$(curl -s -b $J -o /dev/null -w '%{http_code}' -X PATCH $B/api/produtos/$OTHER/imagens/s2 -H 'content-type: application/json' -d '{"url":"/uploads/../x.webp"}')" 400
ok "banner recusa javascript:" "$(curl -s -b $J -o /dev/null -w '%{http_code}' -X POST $B/api/banner-slides -H 'content-type: application/json' -d '{"desktopImageUrl":"/uploads/banners/a.webp","mobileImageUrl":"/uploads/banners/b.webp","linkUrl":"javascript:alert(1)"}')" 400
ok "banner válido aceito" "$(curl -s -b $J -o /dev/null -w '%{http_code}' -X POST $B/api/banner-slides -H 'content-type: application/json' -d '{"desktopImageUrl":"/uploads/banners/a.webp","mobileImageUrl":"/uploads/banners/b.webp","linkUrl":"/cardapio"}')" 201

echo "== webhook forjado"
OID=$(psql_ $DB "select id from \"Order\" limit 1")
ok "webhook sem corpo" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/pagamentos/webhook -H 'content-type: application/json' -d '{}')" 400
ok "webhook de pedido inexistente" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/pagamentos/webhook -H 'content-type: application/json' -d '{"order_nsu":"x","transaction_nsu":"y","invoice_slug":"z"}')" 404

echo "== cabeçalhos de segurança"
H=$(curl -s -D - -o /dev/null $B/cardapio)
for h in "content-security-policy" "x-frame-options: DENY" "x-content-type-options: nosniff" "referrer-policy" "strict-transport-security" "permissions-policy"; do ok "header $h" "$(echo "$H" | grep -ic "^$h")" 1; done
ok "sem X-Powered-By" "$(echo "$H" | grep -ic '^x-powered-by')" 0

echo "== CSP no navegador (Chromium, em container isolado: não instala nada no host)"
docker run --rm --ipc=host --network host -v "$PWD":/work:ro -w /work -e BASE=$B mcr.microsoft.com/playwright:v1.60.0-noble npx tsx scripts/test-csp.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|violações|Refused" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))

echo "== rate limit"
code(){ curl -s -o /dev/null -w '%{http_code}' "$@"; }
for i in $(seq 1 6); do LAST=$(code -X POST $B/api/minha-conta/register -H 'content-type: application/json' -d '{}'); done
ok "register: 6ª tentativa na hora é 429" "$LAST" 429
for i in $(seq 1 21); do LAST=$(code -X POST $B/api/checkout -H 'content-type: application/json' -d '{}'); done
ok "checkout: 21ª tentativa em 10 min é 429" "$LAST" 429
ok "429 traz Retry-After" "$(curl -s -D - -o /dev/null -X POST $B/api/checkout -H 'content-type: application/json' -d '{}' | grep -ic '^retry-after')" 1
for i in $(seq 1 31); do LAST=$(code -X POST $B/api/cupons/validar -H 'content-type: application/json' -d '{"code":"X","subtotal":10}'); done
ok "cupom: 31ª tentativa é 429" "$LAST" 429
ok "cupom com corpo inválido não derruba (400)" "$(code -X POST $B/api/cupons/validar -H 'content-type: application/json' -d '{"code":123}' -H 'x-forwarded-for: 9.9.9.9')" 400
# força bruta no login do painel: 5 senhas erradas bloqueiam a conta, mesmo com a senha certa depois
login(){ C=$(mktemp); T=$(curl -s -c $C $B/api/auth/csrf | python3 -I -c "import json,sys;print(json.load(sys.stdin)['csrfToken'])"); curl -s -b $C -c $C -o /dev/null -X POST $B/api/auth/callback/credentials -d "csrfToken=$T&email=$1&password=$2&json=true"; curl -s -b $C $B/api/auth/session | grep -c ADMIN; rm -f $C; }
for i in 1 2 3 4 5; do login admin@banguelas.com.br errada123 >/dev/null; done
ok "conta bloqueada após 5 erros (senha certa também é recusada)" "$(login admin@banguelas.com.br admin123)" 0

echo "== revogação de sessão de staff"
SJ=$(mktemp)
slogin(){ T=$(curl -s -c $SJ $B/api/auth/csrf | python3 -I -c "import json,sys;print(json.load(sys.stdin)['csrfToken'])"); curl -s -b $SJ -c $SJ -o /dev/null -X POST $B/api/auth/callback/credentials -d "csrfToken=$T&email=$1&password=$2&json=true"; }
sess(){ curl -s -b $SJ $B/api/auth/session; }
api(){ curl -s -b $SJ -o /dev/null -w '%{http_code}' $B/api/clientes; }
# conta própria para não colidir com o bloqueio de força bruta do admin do teste acima
psql_ $DB "insert into \"User\"(id,\"unitId\",name,email,\"passwordHash\",role,active,\"sessionVersion\",\"createdAt\",\"updatedAt\") select 'u-rev',\"unitId\",'Rev','rev@x.com',\"passwordHash\",'ADMIN',true,0,now(),now() from \"User\" where email='admin@banguelas.com.br'"
psql_ $DB "update \"User\" set \"passwordHash\"='$(node -e "console.log(require('bcryptjs').hashSync('Revoga-123456',10))")' where id='u-rev'"
slogin rev@x.com Revoga-123456
ok "sessão válida" "$(sess | grep -c '"role":"ADMIN"')" 1
ok "API do painel responde 200" "$(api)" 200
psql_ $DB "update \"User\" set active=false where id='u-rev'"
ok "usuário desativado: sessão cai na hora" "$(sess | grep -c '"user"')" 0
ok "usuário desativado: API recusa (401)" "$(api)" 401
psql_ $DB "update \"User\" set active=true where id='u-rev'"
ok "reativado: a mesma sessão volta" "$(api)" 200
psql_ $DB "update \"User\" set role='STAFF' where id='u-rev'"
ok "papel vem do banco (rebaixado para STAFF)" "$(sess | grep -c '"role":"STAFF"')" 1
ok "rebaixado: rota de ADMIN passa a recusar" "$(curl -s -b $SJ -o /dev/null -w '%{http_code}' $B/api/financeiro/resumo)" 401
psql_ $DB "update \"User\" set role='ADMIN' where id='u-rev'"
psql_ $DB "update \"User\" set \"sessionVersion\"=\"sessionVersion\"+1 where id='u-rev'"
ok "sessionVersion mudou (senha trocada/revogado): sessão cai" "$(sess | grep -c '"user"')" 0
slogin rev@x.com Revoga-123456
ok "novo login após a revogação funciona" "$(sess | grep -c '"role":"ADMIN"')" 1
# troca de senha pela API encerra a própria sessão
CODE=$(curl -s -b $SJ -o /dev/null -w '%{http_code}' -X POST $B/api/conta/senha -H 'content-type: application/json' -d '{"currentPassword":"Revoga-123456","newPassword":"Outra-senha-9876"}')
ok "troca de senha pela API" "$CODE" 200
ok "após trocar a senha a sessão antiga cai" "$(sess | grep -c '"user"')" 0
slogin rev@x.com Outra-senha-9876
ok "login com a senha nova" "$(sess | grep -c '"role":"ADMIN"')" 1
# cliente: conta desativada pelo painel perde a sessão na hora
CH=$(node -e "console.log(require('bcryptjs').hashSync('Cliente-123456',10))")
UNIT=$(psql_ $DB "select id from \"Unit\" where slug='matriz'"); BRAND=$(psql_ $DB "select \"brandId\" from \"Unit\" where slug='matriz'")
psql_ $DB "insert into \"Customer\"(id,\"brandId\",\"unitId\",name,phone,\"passwordHash\",active,type,\"updatedAt\") values ('c-rev','$BRAND','$UNIT','Cli Rev','17988887777','$CH',true,'RETAIL',now())"
T=$(curl -s -c $SJ $B/api/auth/csrf | python3 -I -c "import json,sys;print(json.load(sys.stdin)['csrfToken'])")
curl -s -b $SJ -c $SJ -o /dev/null -X POST $B/api/auth/callback/customer-credentials -d "csrfToken=$T&identifier=17988887777&password=Cliente-123456&json=true"
ok "cliente: sessão válida" "$(sess | grep -c '"role":"CUSTOMER"')" 1
psql_ $DB "update \"Customer\" set active=false where id='c-rev'"
ok "cliente desativado: sessão cai na hora" "$(sess | grep -c '"user"')" 0
rm -f $SJ

echo "== validação de entrada do painel"
slogin2(){ T=$(curl -s -c $SJ $B/api/auth/csrf | python3 -I -c "import json,sys;print(json.load(sys.stdin)['csrfToken'])"); curl -s -b $SJ -c $SJ -o /dev/null -X POST $B/api/auth/callback/credentials -d "csrfToken=$T&email=$1&password=$2&json=true"; }
SJ=$(mktemp); slogin2 rev@x.com Outra-senha-9876
pj(){ curl -s -b $SJ -o /dev/null -w '%{http_code}' -X "$1" "$B$2" -H 'content-type: application/json' -d "$3"; }
# produto: campos fora da lista são ignorados; valores inválidos recusados
PID2=$(psql_ $DB "select id from \"Product\" where active and kind='SIMPLE' limit 1")
ok "produto: preço negativo recusado" "$(pj PUT /api/produtos/$PID2 '{"price":-5}')" 400
ok "produto: preço texto recusado" "$(pj PUT /api/produtos/$PID2 '{"price":"abc"}')" 400
ok "produto: sourceProductId/priceCustom do corpo são ignorados" "$(pj PUT /api/produtos/$PID2 '{"name":"Nome ok","sourceProductId":"hack","priceCustom":true,"unitId":"x"}')" 200
ok "produto: sourceProductId NÃO foi gravado" "$(psql_ $DB "select count(*) from \"Product\" where id='$PID2' and (\"sourceProductId\"='hack' or \"priceCustom\")")" 0
# cupom: usedCount nunca vem do corpo
curl -s -b $SJ -o /dev/null -X POST $B/api/cupons -H 'content-type: application/json' -d '{"type":"FIXED","code":"teste10","value":10}'
CID=$(psql_ $DB "select id from \"Coupon\" where code='TESTE10'")
ok "cupom: criado em maiúsculas" "$([ -n "$CID" ] && echo sim)" sim
ok "cupom: PATCH com usedCount/unitId é aceito mas ignora esses campos" "$(pj PATCH /api/cupons/$CID '{"active":false,"usedCount":0,"unitId":"x","value":-1}')" 400
ok "cupom: PATCH válido" "$(pj PATCH /api/cupons/$CID '{"active":false,"usedCount":999,"unitId":"x"}')" 200
ok "cupom: usedCount não mudou" "$(psql_ $DB "select \"usedCount\" from \"Coupon\" where id='$CID'")" 0
ok "cupom: % acima de 100 recusado" "$(pj POST /api/cupons '{"type":"PERCENTAGE","code":"x100","value":150}')" 400
# estoque
SID=$(psql_ $DB "select id from \"StockItem\" limit 1")
ok "estoque: quantidade negativa recusada" "$(pj POST /api/estoque/$SID/movimentar '{"type":"IN","quantity":-5}')" 400
ok "estoque: quantidade texto recusada" "$(pj POST /api/estoque/$SID/movimentar '{"type":"IN","quantity":"abc"}')" 400
BEFORE=$(psql_ $DB "select quantity from \"StockItem\" where id='$SID'")
ok "estoque: entrada válida" "$(pj POST /api/estoque/$SID/movimentar '{"type":"IN","quantity":7}')" 200
ok "estoque: saldo somou 7" "$(psql_ $DB "select quantity from \"StockItem\" where id='$SID'")" $((BEFORE+7))
# checkout: limites de tamanho (IP diferente para não cair no rate limit)
BIG=$(python3 -I -c "print('a'*600)")
ok "checkout: observação gigante recusada (422)" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/checkout -H 'content-type: application/json' -H 'x-forwarded-for: 7.7.7.7' -d "{\"customer\":{\"name\":\"X Y\",\"phone\":\"17999990000\"},\"type\":\"PICKUP\",\"paymentMethod\":\"PIX\",\"notes\":\"$BIG\",\"items\":[{\"productId\":\"$PID2\",\"quantity\":1}]}")" 422
ok "checkout: quantidade absurda recusada (422)" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/checkout -H 'content-type: application/json' -H 'x-forwarded-for: 7.7.7.8' -d "{\"customer\":{\"name\":\"X Y\",\"phone\":\"17999990000\"},\"type\":\"PICKUP\",\"paymentMethod\":\"PIX\",\"items\":[{\"productId\":\"$PID2\",\"quantity\":999999}]}")" 422

echo "== entrega: zona calculada no servidor pelo endereço"
npx tsx scripts/test-delivery-zone.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|FALHA|Error|code:|Invalid|→" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))
echo "== Goomer: baixa de estoque e casamento de nomes"
npx tsx scripts/test-goomer-estoque.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|FALHA" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))
ADDR_SP='"address":{"cep":"01001-000","street":"Praça da Sé","number":"1","neighborhood":"Centro","city":"São Paulo","state":"SP"}'
ADDR_FORA='"address":{"cep":"13010-000","street":"Rua X","number":"1","neighborhood":"Centro","city":"Campinas","state":"SP"}'
ok "taxa: endereço fora das zonas não tem entrega" "$(curl -s -X POST $B/api/entrega/taxa -H 'content-type: application/json' -H 'x-forwarded-for: 7.7.8.1' -d "${ADDR_FORA#\"address\":}" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["reason"], d["zone"])')" "out_of_range None"
ok "taxa: endereço da zona devolve a zona sem custo do entregador" "$(curl -s -X POST $B/api/entrega/taxa -H 'content-type: application/json' -H 'x-forwarded-for: 7.7.8.1' -d "${ADDR_SP#\"address\":}" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["reason"], d["zone"]["fee"], "courierFee" in d["zone"])')" "ok 8 False"
ok "checkout: entrega fora das zonas é recusada (antes saía com frete R$ 0)" "$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/checkout -H 'content-type: application/json' -H 'x-forwarded-for: 7.7.8.2' -d "{\"customer\":{\"name\":\"X Y\",\"phone\":\"17999990011\"},\"type\":\"DELIVERY\",$ADDR_FORA,\"paymentMethod\":\"CASH\",\"items\":[{\"productId\":\"$PID2\",\"quantity\":3}]}")" 422
R=$(curl -s -X POST $B/api/checkout -H 'content-type: application/json' -H 'x-forwarded-for: 7.7.8.3' -d "{\"customer\":{\"name\":\"X Y\",\"phone\":\"17999990012\"},\"type\":\"DELIVERY\",$ADDR_SP,\"deliveryZoneId\":\"zona-forjada\",\"paymentMethod\":\"CASH\",\"items\":[{\"productId\":\"$PID2\",\"quantity\":3}]}")
ok "checkout: zona enviada pelo navegador é ignorada; taxa vem da zona do endereço" "$(echo "$R" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["deliveryFee"] == (0 if d["subtotal"] >= 80 else 8))' 2>/dev/null || echo "$R")" "True"
ok "checkout: endereço salvo com a zona calculada" "$(psql_ $DB "select z.name from \"CustomerAddress\" a join \"DeliveryZone\" z on z.id=a.\"deliveryZoneId\" join \"Customer\" c on c.id=a.\"customerId\" where c.phone='17999990012' limit 1")" "SP - Centro / Vila Mariana"
# WhatsApp (n8n): Bearer obrigatório e comparado em tempo constante
ok "whatsapp sem chave: 401" "$(curl -s -o /dev/null -w '%{http_code}' $B/api/whatsapp/cardapio)" 401
ok "whatsapp chave errada: 401" "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer chave-errada' $B/api/whatsapp/cardapio)" 401
ok "whatsapp chave de tamanho diferente: 401" "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer x' $B/api/whatsapp/cardapio)" 401
ok "whatsapp chave certa: 200" "$(curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer chave-de-teste-123' $B/api/whatsapp/cardapio)" 200
# NFS-e: o webservice só pode ser da GISS
ok "NFS-e: URL fora da GISS recusada" "$(pj PUT /api/escola/config '{"cnpj":"1","wsUrl":"https://evil.example.com/ws","wsHomologUrl":"https://ws-ficticio.giss.com.br/x"}')" 400
ok "NFS-e: URL http recusada" "$(pj PUT /api/escola/config '{"cnpj":"1","wsUrl":"http://ws-sjrp.giss.com.br/x","wsHomologUrl":"https://ws-ficticio.giss.com.br/x"}')" 400
ok "NFS-e: URL da GISS aceita" "$(pj PUT /api/escola/config '{"cnpj":"1","wsUrl":"https://ws-sjrp.giss.com.br/service-ws/nf/nfse-ws","wsHomologUrl":"https://ws-ficticio.giss.com.br/x"}')" 200
rm -f $SJ

echo "== usuários da matriz + senha provisória com troca obrigatória"
SJ=$(mktemp); slogin2 rev@x.com Outra-senha-9876
UJ(){ curl -s -b $SJ -H 'content-type: application/json' "$@"; }
R=$(UJ -X POST $B/api/usuarios -d '{"name":"Carol Teste","email":"carol.teste@x.com","role":"ADMIN"}')
TP=$(echo "$R" | python3 -I -c "import json,sys;print(json.load(sys.stdin).get('tempPassword',''))"); UID_N=$(echo "$R" | python3 -I -c "import json,sys;print(json.load(sys.stdin).get('id',''))")
ok "cria usuário e devolve senha provisória" "$([ ${#TP} -ge 10 ] && echo sim)" sim
ok "e-mail repetido é recusado" "$(UJ -o /dev/null -w '%{http_code}' -X POST $B/api/usuarios -d '{"name":"Outra","email":"carol.teste@x.com","role":"STAFF"}')" 409
ok "banco: marcado para trocar a senha" "$(psql_ $DB "select \"mustChangePassword\" from \"User\" where email='carol.teste@x.com'")" t
NJ=$(mktemp); SJ_OLD=$SJ; SJ=$NJ; slogin2 carol.teste@x.com "$TP"
ok "login com a provisória funciona" "$(curl -s -b $NJ $B/api/auth/session | grep -c mustChangePassword)" 1
ok "painel bloqueado antes da troca (API)" "$(curl -s -b $NJ -o /dev/null -w '%{http_code}' $B/api/clientes)" 403
ok "painel bloqueado antes da troca (lista de usuários)" "$(curl -s -b $NJ -o /dev/null -w '%{http_code}' $B/api/usuarios)" 403
ok "troca a senha" "$(curl -s -b $NJ -o /dev/null -w '%{http_code}' -X POST $B/api/conta/senha -H 'content-type: application/json' -d "{\"currentPassword\":\"$TP\",\"newPassword\":\"Carol-nova-2026\"}")" 200
SJ=$NJ; : > $NJ; slogin2 carol.teste@x.com Carol-nova-2026
ok "depois da troca o painel libera" "$(curl -s -b $NJ -o /dev/null -w '%{http_code}' $B/api/usuarios)" 200
ok "banco: obrigação de troca removida" "$(psql_ $DB "select \"mustChangePassword\" from \"User\" where email='carol.teste@x.com'")" f
SJ=$SJ_OLD
ok "administrador não se desativa" "$(UJ -o /dev/null -w '%{http_code}' -X PATCH $B/api/usuarios/$(psql_ $DB "select id from \"User\" where email='rev@x.com'") -d '{"active":false}')" 409
R=$(UJ -X PATCH $B/api/usuarios/$UID_N -d '{"resetPassword":true}')
ok "nova senha provisória volta a exigir troca" "$(psql_ $DB "select \"mustChangePassword\" from \"User\" where email='carol.teste@x.com'")" t
ok "desativar encerra o acesso" "$(UJ -o /dev/null -w '%{http_code}' -X PATCH $B/api/usuarios/$UID_N -d '{"active":false}')" 200
rm -f $SJ $NJ

echo "== edição de cupom pela tela (Chromium)"
docker run --rm --ipc=host --network host -v "$PWD":/work:ro -w /work -e BASE=$B -e EMAIL=rev@x.com -e PASS=Outra-senha-9876 mcr.microsoft.com/playwright:v1.60.0-noble npx tsx scripts/test-cupom-ui.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))
ok "banco: valor 25, descrição e validade (fim do dia em Brasília)" "$(psql_ $DB "select value||'|'||description||'|'||to_char(\"validTo\" at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI') from \"Coupon\" where code='TESTE10'")" "25|Cupom editado pela tela|2031-01-01T02:59"

echo "== produtos pela tela: novo produto + foto (Chromium e Firefox)"
docker run --rm --ipc=host --network host -v "$PWD":/work:ro -w /work -e BASE=$B -e EMAIL=rev@x.com -e PASS=Outra-senha-9876 mcr.microsoft.com/playwright:v1.60.0-noble npx tsx scripts/test-produto-ui.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|FALHA|console|^\s+(error|warning)" | sed 's/^/   /'; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))

echo "== login Google atrás do proxy (produção simulada: HOSTNAME=0.0.0.0, BASE_DOMAIN, AUTH_HOST)"
(env HOSTNAME=0.0.0.0 PORT=3997 NEXTAUTH_URL=https://cardapio.banguelas.com.br NEXTAUTH_SECRET=teste BASE_DOMAIN=banguelas.com.br AUTH_HOST=cardapio.banguelas.com.br nohup npx next start >/dev/null 2>&1 &)
for i in $(seq 1 30); do curl -s -o /dev/null localhost:3997/api/unit && break; sleep 1; done
G=localhost:3997/api/minha-conta/google
loc(){ curl -s -o /dev/null -D - "$@" | grep -i "^location" | tr -d '\r' | sed 's/^[Ll]ocation: //'; }
ok "matriz: start volta para o domínio público (não localhost)" "$(loc -H 'Host: cardapio.banguelas.com.br' -H 'X-Forwarded-Proto: https' "$G/start?returnTo=/minha-conta")" "https://cardapio.banguelas.com.br/minha-conta/login/google"
ok "franquia: start segue para o AUTH_HOST levando o slug" "$(loc -H 'Host: ribeirao.banguelas.com.br' -H 'X-Forwarded-Proto: https' "$G/start?returnTo=/minha-conta")" "https://cardapio.banguelas.com.br/api/minha-conta/google/start?unit=ribeirao&returnTo=%2Fminha-conta"
ok "Host forjado cai no AUTH_HOST" "$(loc -H 'Host: evil.com' -H 'X-Forwarded-Proto: https' "$G/start")" "https://cardapio.banguelas.com.br/minha-conta/login/google"
ok "finish devolve à unidade de origem (franquia)" "$(loc -H 'Host: cardapio.banguelas.com.br' -H 'X-Forwarded-Proto: https' -H 'Cookie: bg_login=%7B%22unit%22%3A%22ribeirao%22%2C%22returnTo%22%3A%22%2Fminha-conta%22%7D' $G/finish)" "https://ribeirao.banguelas.com.br/minha-conta/login?erro=google"
ok "finish matriz" "$(loc -H 'Host: cardapio.banguelas.com.br' -H 'X-Forwarded-Proto: https' $G/finish)" "https://cardapio.banguelas.com.br/minha-conta/login?erro=google"
ok "cookie do login Google é Secure em produção" "$(curl -s -o /dev/null -D - -H 'Host: cardapio.banguelas.com.br' -H 'X-Forwarded-Proto: https' "$G/start" | grep -i '^set-cookie: bg_login' | grep -ci 'secure')" 1

echo "== cardápio: pop-up de unidades (Chromium, desktop e celular)"
BRAND=$(psql_ $DB "select \"brandId\" from \"Unit\" where slug='matriz'")
psql_ $DB "insert into \"Unit\"(id,\"brandId\",type,name,slug,city,state,active,\"updatedAt\") values ('u-fr','$BRAND','FRANCHISE','Banguelas Ribeirão','ribeirao','Ribeirão Preto','SP',true,now())"
ok "franquia nova nasce fora do site" "$(psql_ $DB "select listed from \"Unit\" where id='u-fr'")" f
for PH in single multi; do
  [ $PH = multi ] && psql_ $DB "update \"Unit\" set listed=true where id='u-fr'"
  docker run --rm --ipc=host --network host -v "$PWD":/work:ro -w /work -e BASE=$B -e PHASE=$PH mcr.microsoft.com/playwright:v1.60.0-noble npx tsx scripts/test-seletor-unidade-ui.ts 2>&1 | grep -E "^(ok|FAIL)|tudo ok|FALHA" | sed "s/^/   [$PH] /"; [ "${PIPESTATUS[0]}" = 0 ] || FAILS=$((FAILS+1))
done
psql_ $DB "update \"Unit\" set active=false where id='u-fr'"
ok "franquia desativada sai da lista do site" "$(curl -s $B/api/unidades | grep -c ribeirao)" 0
psql_ $DB "update \"Unit\" set active=true where id='u-fr'"

echo "== login único do painel: cada usuário cai na própria unidade"
FH=$(node -e "console.log(require('bcryptjs').hashSync('Franquia-123456',10))")
psql_ $DB "insert into \"User\"(id,\"unitId\",name,email,\"passwordHash\",role,active,\"sessionVersion\",\"createdAt\",\"updatedAt\") values ('u-fra','u-fr','Ana Fr','ana.fr@x.com','$FH','ADMIN',true,0,now(),now())"
RS="--resolve localhost:$PORT:127.0.0.1 --resolve ribeirao.localhost:$PORT:127.0.0.1"; FR=http://ribeirao.localhost:$PORT
ulogin(){ : > $3; T=$(curl -s $RS -c $3 "$1/api/auth/csrf" | python3 -I -c "import json,sys;print(json.load(sys.stdin)['csrfToken'])"); curl -s $RS -b $3 -c $3 -o /dev/null -X POST "$1/api/auth/callback/credentials" --data-urlencode "csrfToken=$T" --data-urlencode "email=$2" --data-urlencode "password=Franquia-123456" -d json=true; }
uloc(){ curl -s $RS -b $1 -o /dev/null -w '%{redirect_url}' "$2"; }
UJ1=$(mktemp); UJ2=$(mktemp)
ulogin $B ana.fr@x.com $UJ1
ok "franqueado no link padrão é levado à franquia (sem sessão compartilhada: login lá)" "$(uloc $UJ1 $B/admin/entrar)" "$FR/admin/login?unidade=Banguelas%20Ribeir%C3%A3o"
ok "franqueado abrindo o painel da matriz não entra em loop: vai ao /admin/entrar" "$(uloc $UJ1 $B/admin/pedidos)" "$B/admin/entrar"
ok "franqueado não lê pedidos da matriz (API)" "$(curl -s $RS -b $UJ1 -o /dev/null -w '%{http_code}' $B/api/pedidos)" 403
ulogin $FR ana.fr@x.com $UJ2
ok "franqueado no link da franquia fica no painel dela" "$(uloc $UJ2 $FR/admin/entrar)" "$FR/admin"
ok "painel da franquia abre" "$(curl -s $RS -b $UJ2 -o /dev/null -w '%{http_code}' $FR/admin)" 200
ok "sem login: /admin/entrar pede login" "$(uloc /dev/null $B/admin/entrar)" "$B/admin/login"
ok "?unidade= da tela de login não injeta HTML" "$(curl -s $RS "$B/admin/login?unidade=%3Cscript%3Ealert(1)%3C/script%3E" | grep -c '<script>alert(1)')" 0
psql_ $DB "update \"Unit\" set active=false where id='u-fr'"
sleep 61  # cache de unidades (60 s)
ok "franquia desativada: login único avisa em vez de redirecionar" "$(uloc $UJ1 $B/admin/entrar)" "$B/admin/login?erro=unidade-inativa"
psql_ $DB "update \"Unit\" set active=true where id='u-fr'"
# produção simulada com sessão compartilhada entre subdomínios (COOKIE_DOMAIN): chega logado na franquia
(env HOSTNAME=0.0.0.0 PORT=3996 NEXTAUTH_URL=https://cardapio.banguelas.com.br NEXTAUTH_SECRET=teste BASE_DOMAIN=banguelas.com.br AUTH_HOST=cardapio.banguelas.com.br COOKIE_DOMAIN=.banguelas.com.br nohup npx next start >/dev/null 2>&1 &)
for i in $(seq 1 30); do curl -s -o /dev/null localhost:3996/api/unit && break; sleep 1; done
PH=(-H 'Host: cardapio.banguelas.com.br' -H 'X-Forwarded-Proto: https')
CK=$(curl -s "${PH[@]}" -D - -o $UJ1 localhost:3996/api/auth/csrf | grep -i '^set-cookie' | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//' | tr -d '\r' | paste -sd';')
T=$(python3 -I -c "import json;print(json.load(open('$UJ1'))['csrfToken'])")
TOK=$(curl -s "${PH[@]}" -H "Cookie: $CK" -D - -o /dev/null -X POST localhost:3996/api/auth/callback/credentials --data-urlencode "csrfToken=$T" --data-urlencode "email=ana.fr@x.com" --data-urlencode "password=Franquia-123456" -d json=true | grep -i '^set-cookie: __Secure-bgl.session-token' | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//' | tr -d '\r')
ok "produção: cookie da sessão vale para .banguelas.com.br" "$(curl -s "${PH[@]}" -H "Cookie: $CK" -D - -o /dev/null -X POST localhost:3996/api/auth/callback/credentials --data-urlencode "csrfToken=$T" --data-urlencode "email=ana.fr@x.com" --data-urlencode "password=Franquia-123456" -d json=true | grep -i '^set-cookie: __Secure-bgl.session-token' | grep -ci 'domain=.banguelas.com.br')" 1
ok "produção: link padrão leva direto ao painel da franquia" "$(curl -s "${PH[@]}" -H "Cookie: $TOK" -o /dev/null -D - localhost:3996/admin/entrar | grep -i '^location' | tr -d '\r' | sed 's/^[Ll]ocation: //')" "https://ribeirao.banguelas.com.br/admin"
ok "produção: a mesma sessão abre o painel da franquia" "$(curl -s -H 'Host: ribeirao.banguelas.com.br' -H 'X-Forwarded-Proto: https' -H "Cookie: $TOK" -o /dev/null -w '%{http_code}' localhost:3996/admin)" 200
ok "produção: e não abre pedidos da matriz" "$(curl -s "${PH[@]}" -H "Cookie: $TOK" -o /dev/null -w '%{http_code}' localhost:3996/api/pedidos)" 403
ok "produção: Host forjado não vira destino" "$(curl -s -H 'Host: evil.com' -H 'X-Forwarded-Proto: https' -H "Cookie: $TOK" -o /dev/null -D - localhost:3996/admin/entrar | grep -i '^location' | tr -d '\r' | sed 's/^[Ll]ocation: //')" "https://ribeirao.banguelas.com.br/admin"
rm -f $UJ1 $UJ2

# sessão antiga (cookie só do host, servidor sem COOKIE_DOMAIN) não vale no servidor com COOKIE_DOMAIN: nome diferente
CK7=$(curl -s "${PH[@]}" -D - -o $UJ1.c localhost:3997/api/auth/csrf | grep -i '^set-cookie' | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//' | tr -d '\r' | paste -sd';')
T7=$(python3 -I -c "import json;print(json.load(open('$UJ1.c'))['csrfToken'])")
OLD=$(curl -s "${PH[@]}" -H "Cookie: $CK7" -D - -o /dev/null -X POST localhost:3997/api/auth/callback/credentials --data-urlencode "csrfToken=$T7" --data-urlencode "email=ana.fr@x.com" --data-urlencode "password=Franquia-123456" -d json=true | grep -i '^set-cookie: __Secure-next-auth.session-token' | sed 's/^[Ss]et-[Cc]ookie: //; s/;.*//' | tr -d '\r')
ok "sessão antiga existe no servidor sem COOKIE_DOMAIN" "$(curl -s "${PH[@]}" -H "Cookie: $OLD" localhost:3997/api/auth/session | grep -c '"user"')" 1
ok "com COOKIE_DOMAIN o cookie antigo é ignorado (sem sessão fantasma)" "$(curl -s "${PH[@]}" -H "Cookie: $OLD" localhost:3996/api/auth/session | grep -c '"user"')" 0
rm -f $UJ1.c

echo; [ $FAILS = 0 ] && echo "TUDO OK" || echo "$FAILS FALHA(S)"; exit $FAILS
