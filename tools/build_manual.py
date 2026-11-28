from __future__ import annotations

from pathlib import Path
from typing import Iterable

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Inches, Pt, RGBColor


ROOT = Path(r"C:\Users\Pc\Downloads\projetos\whats")
OUT = ROOT / "manual-nexo-ops"
ASSETS = OUT / "assets"
OUT.mkdir(parents=True, exist_ok=True)
ASSETS.mkdir(parents=True, exist_ok=True)

SCREEN_CONVERSAS = Path(r"C:\Users\Pc\AppData\Local\Temp\codex-clipboard-8d060854-9403-4a75-80ab-f875275ab14a.png")
SCREEN_DESCONECTADO = Path(r"C:\Users\Pc\AppData\Local\Temp\codex-clipboard-e83498be-c376-4c4f-b541-15fee245ed9f.png")
LOGO = Path(r"C:\Users\Pc\Downloads\a9b85f0e-cc8e-461b-8c1a-34d9146ad6e6.jpg")

GREEN = "168C62"
GREEN_DARK = "0B4F3A"
GREEN_PALE = "EAF6F0"
INK = "14201C"
MUTED = "5F6D68"
LINE = "D9E2DE"
LIGHT = "F5F8F7"
YELLOW = "D18A00"
RED = "B23A3A"
GRAY = "7A8581"


def font_path() -> str:
    candidates = [
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
    ]
    return next((p for p in candidates if Path(p).exists()), candidates[-1])


FONT = font_path()


def fnt(size: int, bold: bool = False):
    bold_path = r"C:\Windows\Fonts\segoeuib.ttf"
    path = bold_path if bold and Path(bold_path).exists() else FONT
    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.load_default()


def rounded(draw: ImageDraw.ImageDraw, box, radius: int, fill, outline=None, width=1):
    draw.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)


def make_flow(path: Path):
    img = Image.new("RGB", (1600, 620), "#F7FAF8")
    d = ImageDraw.Draw(img)
    d.text((70, 42), "Fluxo básico do Nexo Ops", fill="#10251D", font=fnt(34, True))
    d.text((70, 88), "A operação segue sempre da conta conectada até a fila auditável.", fill="#5F6D68", font=fnt(22))
    labels = [
        ("1", "Conectar", "Escolha o slot e conecte o WhatsApp", GREEN),
        ("2", "Preparar", "Contatos, grupos e mensagem", "2B73A6"),
        ("3", "Revisar", "Confira conta, público e texto", "7451A8"),
        ("4", "Enviar", "A fila controla o ritmo", "C47717"),
        ("5", "Acompanhar", "Status, falhas e progresso", GREEN_DARK),
    ]
    x = 70
    y = 190
    for i, (num, title, body, color) in enumerate(labels):
        rounded(d, (x, y, x + 270, y + 250), 22, "white", "#D9E2DE", 2)
        d.ellipse((x + 24, y + 24, x + 74, y + 74), fill=f"#{color}")
        d.text((x + 42, y + 31), num, fill="white", font=fnt(25, True))
        d.text((x + 24, y + 100), title, fill="#10251D", font=fnt(27, True))
        lines = body.split(" ")
        line, wrapped = "", []
        for word in lines:
            if len(line + " " + word) > 24:
                wrapped.append(line)
                line = word
            else:
                line = (line + " " + word).strip()
        wrapped.append(line)
        for j, text in enumerate(wrapped):
            d.text((x + 24, y + 150 + j * 30), text, fill="#5F6D68", font=fnt(18))
        if i < len(labels) - 1:
            d.line((x + 286, y + 125, x + 320, y + 125), fill="#92B9A9", width=6)
            d.polygon([(x + 320, y + 125), (x + 305, y + 113), (x + 305, y + 137)], fill="#92B9A9")
        x += 305
    img.save(path)


def make_status(path: Path):
    img = Image.new("RGB", (1500, 480), "#FFFFFF")
    d = ImageDraw.Draw(img)
    d.text((60, 36), "Como interpretar o status do WhatsApp", fill="#10251D", font=fnt(32, True))
    states = [
        ("Conectado", "READY", "#1C9A68", "Pode abrir conversas e enviar"),
        ("Conectando", "CONNECTING / SYNCING", "#D18A00", "Aguarde a sessão terminar de carregar"),
        ("Desconectado", "DEGRADED / ERROR", "#B23A3A", "Reconecte antes de enviar"),
        ("Não configurado", "UNCONFIGURED", "#7A8581", "Slot ainda sem conta vinculada"),
    ]
    x = 60
    for title, code, color, desc in states:
        rounded(d, (x, 120, x + 325, 385), 18, "#F8FAF9", "#D9E2DE", 2)
        d.ellipse((x + 24, 150, x + 80, 206), fill=color)
        d.text((x + 100, 151), title, fill="#10251D", font=fnt(24, True))
        d.text((x + 24, 235), code, fill=color, font=fnt(18, True))
        d.text((x + 24, 280), desc, fill="#5F6D68", font=fnt(17))
        x += 355
    img.save(path)


def make_queue(path: Path):
    img = Image.new("RGB", (1600, 600), "#F7FAF8")
    d = ImageDraw.Draw(img)
    d.text((60, 35), "O que acontece quando a conexão cai", fill="#10251D", font=fnt(34, True))
    steps = [
        ("Estado salvo", "A campanha e cada destinatário continuam registrados", GREEN),
        ("Conexão cai", "O envio para com segurança, sem apagar a fila", RED),
        ("Sessão volta", "O worker espera o WhatsApp ficar READY", YELLOW),
        ("Fila reidratada", "O próximo lote é reconstruído automaticamente", "2B73A6"),
        ("Continua", "Destinatários SENT não são duplicados", GREEN_DARK),
    ]
    x = 55
    for i, (title, body, color) in enumerate(steps):
        rounded(d, (x, 160, x + 280, 470), 20, "white", "#D9E2DE", 2)
        d.rectangle((x, 160, x + 280, 178), fill=f"#{color}")
        d.text((x + 22, 205), title, fill="#10251D", font=fnt(24, True))
        words = body.split()
        line, lines = "", []
        for word in words:
            if len(line + " " + word) > 26:
                lines.append(line)
                line = word
            else:
                line = (line + " " + word).strip()
        lines.append(line)
        for j, text in enumerate(lines):
            d.text((x + 22, 280 + j * 29), text, fill="#5F6D68", font=fnt(18))
        if i < len(steps) - 1:
            d.line((x + 292, 315, x + 325, 315), fill="#92B9A9", width=6)
            d.polygon([(x + 325, 315), (x + 310, 303), (x + 310, 327)], fill="#92B9A9")
        x += 310
    img.save(path)


def redact_screenshot(source: Path, target: Path, disconnected: bool = False):
    if not source.exists():
        return
    img = Image.open(source).convert("RGB")
    # Preserve layout while masking client names, phone numbers, links and message text.
    overlay = img.filter(ImageFilter.GaussianBlur(radius=9))
    if disconnected:
        regions = [(0, 130, 378, img.height), (378, 126, img.width, 210), (870, 210, img.width, 805)]
    else:
        regions = [(0, 130, 375, img.height), (375, 126, 880, 188), (875, 188, img.width, 805)]
    for box in regions:
        img.paste(overlay.crop(box), box)
    d = ImageDraw.Draw(img, "RGBA")
    d.rounded_rectangle((35, 146, 320, 185), radius=8, fill=(11, 79, 58, 220))
    d.text((52, 156), "Dados de exemplo ocultados", fill="white", font=fnt(16, True))
    d.rounded_rectangle((img.width - 345, 230, img.width - 35, 270), radius=8, fill=(11, 79, 58, 220))
    d.text((img.width - 328, 240), "Conteúdo de exemplo ocultado", fill="white", font=fnt(15, True))
    img.save(target, quality=94)


def set_cell_shading(cell, fill: str):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_margins(cell, top=120, start=140, bottom=120, end=140):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for m, v in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{m}"))
        if node is None:
            node = OxmlElement(f"w:{m}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(v))
        node.set(qn("w:type"), "dxa")


def set_table_borders(table, color=LINE, size="6"):
    tbl = table._tbl
    tbl_pr = tbl.tblPr
    borders = tbl_pr.first_child_found_in("w:tblBorders")
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        tbl_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        tag = f"w:{edge}"
        element = borders.find(qn(tag))
        if element is None:
            element = OxmlElement(tag)
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), size)
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)


def add_page_number(paragraph):
    run = paragraph.add_run()
    fld_char1 = OxmlElement("w:fldChar")
    fld_char1.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    fld_char2 = OxmlElement("w:fldChar")
    fld_char2.set(qn("w:fldCharType"), "end")
    run._r.append(fld_char1)
    run._r.append(instr)
    run._r.append(fld_char2)


def set_run_font(run, size=None, bold=None, color=INK, name="Aptos"):
    run.font.name = name
    run._element.get_or_add_rPr().rFonts.set(qn("w:ascii"), name)
    run._element.get_or_add_rPr().rFonts.set(qn("w:hAnsi"), name)
    if size:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)


def add_text(doc, text: str, bold_lead: str | None = None, style=None, space_after=6):
    p = doc.add_paragraph(style=style)
    p.paragraph_format.space_after = Pt(space_after)
    p.paragraph_format.line_spacing = 1.12
    if bold_lead and text.startswith(bold_lead):
        r = p.add_run(bold_lead)
        set_run_font(r, bold=True)
        r2 = p.add_run(text[len(bold_lead):])
        set_run_font(r2)
    else:
        r = p.add_run(text)
        set_run_font(r)
    return p


def add_bullet(doc, text: str, level=0):
    p = doc.add_paragraph(style="List Bullet" if level == 0 else "List Bullet 2")
    p.paragraph_format.space_after = Pt(3)
    p.paragraph_format.left_indent = Cm(0.55 + level * 0.35)
    r = p.add_run(text)
    set_run_font(r, 10.5)
    return p


def add_heading(doc, text: str, level=1):
    p = doc.add_paragraph(style=f"Heading {level}")
    p.paragraph_format.keep_with_next = True
    r = p.add_run(text)
    set_run_font(r, 16 if level == 1 else 12.5, bold=True, color=INK)
    return p


def add_caption(doc, text: str):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(12)
    r = p.add_run(text)
    set_run_font(r, 9, color=MUTED)
    r.italic = True
    return p


def add_picture(doc, path: Path, width_cm: float, caption: str):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    p.paragraph_format.space_after = Pt(0)
    p.add_run().add_picture(str(path), width=Cm(width_cm))
    add_caption(doc, caption)


def add_table(doc, headers: list[str], rows: Iterable[Iterable[str]], widths: list[float] | None = None):
    rows_list = [list(row) for row in rows]
    table = doc.add_table(rows=1, cols=len(headers))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    set_table_borders(table)
    header = table.rows[0]
    set_repeat_table_header(header)
    for i, value in enumerate(headers):
        cell = header.cells[i]
        set_cell_shading(cell, GREEN_DARK)
        set_cell_margins(cell, 130, 150, 130, 150)
        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        r = p.add_run(value)
        set_run_font(r, 9.5, bold=True, color="FFFFFF")
    for ridx, row in enumerate(rows_list):
        cells = table.add_row().cells
        for i, value in enumerate(row):
            set_cell_shading(cells[i], "FFFFFF" if ridx % 2 == 0 else LIGHT)
            set_cell_margins(cells[i], 120, 150, 120, 150)
            cells[i].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            p = cells[i].paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            r = p.add_run(str(value))
            set_run_font(r, 9.5)
    if widths:
        for row in table.rows:
            for i, width in enumerate(widths):
                row.cells[i].width = Cm(width)
    doc.add_paragraph().paragraph_format.space_after = Pt(1)
    return table


def configure_document(doc: Document):
    section = doc.sections[0]
    section.top_margin = Cm(1.7)
    section.bottom_margin = Cm(1.55)
    section.left_margin = Cm(1.85)
    section.right_margin = Cm(1.85)
    section.header_distance = Cm(0.7)
    section.footer_distance = Cm(0.7)
    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = "Aptos"
    normal._element.rPr.rFonts.set(qn("w:ascii"), "Aptos")
    normal._element.rPr.rFonts.set(qn("w:hAnsi"), "Aptos")
    normal.font.size = Pt(10.5)
    normal.font.color.rgb = RGBColor.from_string(INK)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.12
    for name, size in (("Title", 28), ("Heading 1", 16), ("Heading 2", 12.5), ("Heading 3", 11)):
        st = styles[name]
        st.font.name = "Aptos Display" if name == "Title" else "Aptos"
        st._element.rPr.rFonts.set(qn("w:ascii"), st.font.name)
        st._element.rPr.rFonts.set(qn("w:hAnsi"), st.font.name)
        st.font.size = Pt(size)
        st.font.bold = True
        st.font.color.rgb = RGBColor.from_string(INK)
    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = header.add_run("NEXO OPS  ·  MANUAL DO OPERADOR")
    set_run_font(r, 8.5, bold=True, color=GREEN_DARK)
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = footer.add_run("Nexo Ops  ·  Uso operacional  ·  Página ")
    set_run_font(r, 8.5, color=MUTED)
    add_page_number(footer)


def build_docx() -> Path:
    for source, target, disconnected in [
        (SCREEN_CONVERSAS, ASSETS / "conversas-sanitizada.png", False),
        (SCREEN_DESCONECTADO, ASSETS / "desconectado-sanitizada.png", True),
    ]:
        redact_screenshot(source, target, disconnected)
    make_flow(ASSETS / "fluxo-operacional.png")
    make_status(ASSETS / "status-whatsapp.png")
    make_queue(ASSETS / "recuperacao-fila.png")

    doc = Document()
    configure_document(doc)

    # Cover
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(58)
    p.paragraph_format.space_after = Pt(6)
    r = p.add_run("NEXO OPS")
    set_run_font(r, 11, bold=True, color=GREEN_DARK)
    p = doc.add_paragraph(style="Title")
    p.paragraph_format.space_after = Pt(12)
    r = p.add_run("Manual do Operador")
    set_run_font(r, 29, bold=True, color=INK, name="Aptos Display")
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(18)
    r = p.add_run("Guia simples para conectar contas, cuidar dos contatos, conversar e acompanhar envios")
    set_run_font(r, 14, color=MUTED)
    if LOGO.exists():
        add_picture(doc, LOGO, 5.0, "Identidade visual Nexo Ops")
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(14)
    p.paragraph_format.space_after = Pt(2)
    r = p.add_run("Versão operacional")
    set_run_font(r, 10, bold=True, color=GREEN_DARK)
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(0)
    r = p.add_run("Outubro de 2026")
    set_run_font(r, 10, color=MUTED)
    doc.add_page_break()

    add_heading(doc, "Como usar este manual", 1)
    add_text(doc, "Este guia foi escrito para quem opera o Nexo Ops no dia a dia e não precisa conhecer tecnologia. Siga os passos na ordem: primeiro confirme o slot e o status do WhatsApp, depois prepare o público, revise a mensagem e só então acompanhe a fila.")
    add_text(doc, "Regra de segurança: uma conta precisa estar conectada e pronta antes de abrir conversas ou iniciar um envio. Se o status estiver amarelo ou vermelho, espere a sincronização ou reconecte a conta.", bold_lead="Regra de segurança:")
    add_table(doc, ["Se você quer...", "Comece por..."], [
        ("Atender uma pessoa", "Seção 4 - Central de Conversas"),
        ("Enviar para uma lista privada", "Seção 6 - Novo envio"),
        ("Publicar em grupos", "Seção 7 - Publicar em grupos"),
        ("Enviar para várias regiões", "Seção 8 - Multi-região"),
        ("Entender uma fila parada", "Seção 9 - Filas e recuperação"),
    ], [6.4, 8.8])

    add_heading(doc, "Visão rápida da operação", 1)
    add_picture(doc, ASSETS / "fluxo-operacional.png", 16.7, "Fluxo recomendado para qualquer operação")
    add_text(doc, "O sistema separa conta, público e fila. Isso ajuda a evitar o erro mais comum: escolher a conta certa, mas enviar para o público errado.")

    add_heading(doc, "1. Entrar e reconhecer a tela inicial", 1)
    add_text(doc, "Depois de abrir o Nexo Ops, a página inicial mostra os indicadores do dia, os slots organizados por região e os atalhos de operação. Cada slot representa uma conta WhatsApp independente, como 1A, 1B, 2A e 2B.")
    add_table(doc, ["Área", "Para que serve"], [
        ("Indicadores do topo", "Resumo de contas conectadas, fila, enviados e notificações."),
        ("Cards dos slots", "Mostram cidade, nome da conta, status e ações disponíveis."),
        ("Conversas", "Abre a Central de Conversas da conta selecionada."),
        ("Novo envio", "Abre o compositor para contatos privados, grupos ou multi-região."),
        ("Notificações", "Mostra mensagens e alertas operacionais não lidos."),
        ("Configurações", "Ajusta tema e preferências de notificação."),
    ], [5.2, 10.0])
    add_text(doc, "O código do slot já identifica a conta. Por exemplo, 1A é diferente de 1B; mantenha essa distinção ao escolher público, grupo e mensagem.", bold_lead="O código do slot já identifica a conta.")

    add_heading(doc, "2. Conectar uma conta WhatsApp", 1)
    add_text(doc, "No card do slot, clique em Configurar WhatsApp ou Reconectar WhatsApp. O sistema exibirá um QR Code quando for necessário autenticar a conta. Escaneie o QR Code pelo WhatsApp do telefone que pertence àquele slot.")
    add_picture(doc, ASSETS / "status-whatsapp.png", 16.7, "Legenda visual dos status exibidos nos cards")
    add_text(doc, "Não feche o painel durante a sincronização. Quando o status ficar verde, a conta está pronta. Se aparecer vermelho, não tente enviar: abra a opção de reconexão e aguarde a sessão ser restaurada.")
    add_table(doc, ["Status", "Ação do operador"], [
        ("Verde - Conectado", "Pode conversar, sincronizar e enviar."),
        ("Amarelo - Conectando", "Aguarde a sincronização terminar."),
        ("Vermelho - Desconectado", "Reconecte o WhatsApp antes de operar."),
        ("Cinza - Não configurado", "Vincule uma conta ao slot."),
    ], [5.3, 9.9])

    add_heading(doc, "3. Contatos", 1)
    add_text(doc, "Abra Contatos no menu do slot. A lista pertence somente àquele slot; contatos da 1A não são misturados automaticamente com a 2A.")
    add_table(doc, ["Opção", "Quando usar"], [
        ("Sincronizar WhatsApp", "Trazer contatos e chats que a sessão disponibiliza."),
        ("Importar de grupo", "Escolher um grupo real e importar participantes selecionados."),
        ("Importar CSV/XLSX", "Carregar uma lista externa com nome e telefone."),
        ("Adicionar manualmente", "Cadastrar um contato individual sem digitar dezenas de registros."),
        ("Editar", "Corrigir o nome sem recriar a conversa ou perder o histórico."),
    ], [6.4, 8.8])
    add_text(doc, "Ao importar, o sistema normaliza o telefone e identifica Novo, Duplicado ou Inválido antes de gravar. Importar um número não significa que ele está autorizado para envio; elegibilidade e consentimento continuam sendo regras separadas.")
    add_text(doc, "Para adicionar: escolha o slot, clique em Adicionar contato, informe nome e telefone, revise o número normalizado e salve. Se o telefone já existir, edite o cadastro em vez de criar outro.")

    add_heading(doc, "4. Central de Conversas", 1)
    add_text(doc, "A Central de Conversas é o espaço de atendimento. No lado esquerdo ficam busca, filtros e conversas da conta ativa. No lado direito aparece a conversa escolhida e o campo para responder.")
    if (ASSETS / "conversas-sanitizada.png").exists():
        add_picture(doc, ASSETS / "conversas-sanitizada.png", 16.7, "Central de Conversas com dados de exemplo ocultados")
    add_table(doc, ["Elemento", "Como usar"], [
        ("Busca", "Digite nome ou telefone para localizar uma conversa."),
        ("Todas / Não lidas", "Alterne entre a lista completa e o que precisa de atenção."),
        ("Privadas / Grupos / Contatos", "Filtre o tipo de conversa exibido."),
        ("Campo de mensagem", "Digite e envie texto para a conversa selecionada."),
        ("Mídia", "Use os controles do compositor para áudio, imagem, vídeo, documento e figurinha quando disponíveis."),
        ("Responder / Encaminhar / Reagir", "Ações da mensagem selecionada, quando suportadas."),
    ], [6.6, 8.6])
    add_text(doc, "Se a conversa estiver desconectada, o campo de envio fica bloqueado. Isso é esperado: reconecte o slot e volte à conversa depois que o card ficar verde.")

    add_heading(doc, "5. Editar o nome de um contato", 1)
    add_text(doc, "Quando o nome exibido estiver incorreto, use o ícone Editar no contato. Altere somente o nome necessário e salve. O nome manual tem prioridade sobre atualizações automáticas e o histórico da conversa permanece no mesmo lugar.")
    add_text(doc, "Se o WhatsApp fornecer apenas um telefone, o Nexo Ops não inventa um nome. Você pode corrigir manualmente quando souber a identificação correta.")

    add_heading(doc, "6. Novo envio para contatos privados", 1)
    add_text(doc, "Clique em Novo envio e escolha Enviar para contatos. Selecione a conta/slot, escolha a lista e marque os destinatários elegíveis. O editor de mensagem permite texto, placeholders, mídia e recursos de IA local quando disponíveis.")
    add_table(doc, ["Etapa", "Conferência"], [
        ("Conta", "O código do slot e a cidade são os esperados?"),
        ("Público", "Está usando contatos cadastrados e elegíveis?"),
        ("Mensagem", "O texto e a mídia estão corretos?"),
        ("Revisão", "A quantidade de destinatários está correta?"),
        ("Publicar", "Inicie somente depois da revisão."),
    ], [5.0, 10.2])
    add_text(doc, "A fila envia em lotes controlados. Não feche a plataforma para acelerar o envio; o sistema registra o andamento para continuar com segurança.")

    add_heading(doc, "7. Publicar em grupos", 1)
    add_text(doc, "No fluxo Novo envio, escolha Publicar em grupos. Os grupos vêm da sessão WhatsApp real. Pesquise, selecione um ou vários grupos e confira a quantidade antes de publicar.")
    add_bullet(doc, "Somente grupos dos quais a conta participa aparecem como elegíveis.")
    add_bullet(doc, "Grupos que permitem mensagens apenas de administradores podem aparecer indisponíveis.")
    add_bullet(doc, "O texto pode usar {{cidade}}, {{regiao}}, {{slot}}, {{grupo}} e {{link}}.")
    add_bullet(doc, "Cada grupo recebe um registro separado de queued, processing, sent ou failed.")
    add_text(doc, "Antes de publicar, confira conta, grupos selecionados, mensagem renderizada e link. Se o preview do link não estiver disponível, o texto e a URL ainda podem ser enviados normalmente.")

    add_heading(doc, "8. Multi-região", 1)
    add_text(doc, "Use Multi-região quando uma mesma campanha precisa trabalhar com várias contas. O sistema preserva os dois destinos: Contatos privados e Grupos. A conta e o público de cada região continuam separados.")
    add_table(doc, ["Regra", "O que significa"], [
        ("Seleção automática", "O slot/cidade já aparece identificado no nome; confira antes de prosseguir."),
        ("Limite por região", "Cada região trabalha no máximo 15 destinatários por rodada."),
        ("A e B da mesma região", "1A e 1B somam o limite da região correspondente."),
        ("Pausa entre rodadas", "Após passar pelas regiões, o sistema respeita a pausa global configurada."),
        ("Progresso", "Acompanhe total, enviados, pendentes, pulados, falhas e em processamento."),
    ], [5.4, 9.8])
    add_text(doc, "Nunca use o tamanho momentâneo da fila como se fosse o total da campanha. A fila pode conter apenas a próxima rodada; o total permanece salvo na campanha.", bold_lead="Nunca use o tamanho momentâneo da fila como se fosse o total da campanha.")

    add_heading(doc, "9. Filas, pausa e recuperação", 1)
    add_picture(doc, ASSETS / "recuperacao-fila.png", 16.7, "Recuperação automática após perda temporária de conexão")
    add_text(doc, "Quando a conexão cai, o Nexo Ops não apaga a campanha nem recomeça do zero. O estado de cada destinatário fica persistido. Ao restaurar a sessão, o worker reconstrói o próximo trabalho e continua.")
    add_table(doc, ["Estado", "Significado"], [
        ("PENDING", "Ainda não entrou em processamento."),
        ("QUEUED / WAITING", "Está aguardando na fila."),
        ("ACTIVE / PROCESSING", "Está sendo processado agora."),
        ("SENT", "Foi confirmado como enviado."),
        ("FAILED", "Falhou e pode exigir revisão ou nova tentativa."),
        ("SKIPPED", "Foi pulado por uma regra de elegibilidade ou segurança."),
        ("CANCELLED", "Foi cancelado pelo operador ou pela campanha."),
    ], [6.0, 9.2])
    add_text(doc, "A recuperação não deve duplicar o que já está SENT. Se a conta voltar com outra identidade WhatsApp, a campanha pausa para evitar envio pela conta errada.")

    add_heading(doc, "10. Notificações", 1)
    add_text(doc, "O backend continua registrando mensagens e alertas mesmo quando a interface está fechada. Ao reabrir a plataforma, as notificações não lidas aparecem sem reproduzir uma sequência de sons antigos. Mensagens novas depois da abertura podem gerar som e aviso normal, conforme a preferência configurada.")
    add_bullet(doc, "Abra Notificações no topo para consultar o histórico não lido.")
    add_bullet(doc, "Clique em uma notificação para abrir a conversa relacionada, quando houver.")
    add_bullet(doc, "Use Configurações para ajustar som, volume e preferências por conta.")
    add_text(doc, "Se o aviso estiver relacionado a um slot vermelho, reconecte a conta antes de responder.")

    add_heading(doc, "11. Configurações e temas", 1)
    add_text(doc, "Em Configurações, ajuste o tema Claro, Escuro ou Grafite e as preferências de notificação. O tema muda apenas a aparência; não altera contas, filas, contatos ou campanhas.")
    add_table(doc, ["Tema", "Recomendação"], [
        ("Claro", "Use em ambientes com muita luz."),
        ("Escuro", "Reduz o brilho em uso prolongado."),
        ("Grafite", "Equilibra contraste e aparência mais neutra."),
    ], [5.1, 10.1])

    add_heading(doc, "12. Problemas comuns", 1)
    add_table(doc, ["Problema", "O que fazer"], [
        ("Slot vermelho", "Abra Reconectar WhatsApp e aguarde o status verde."),
        ("QR Code expirou", "Feche o QR atual e inicie a conexão novamente."),
        ("Conversa não envia", "Verifique se a conta da conversa está conectada."),
        ("Fila parada", "Confira status da conta e aguarde a recuperação automática; não crie uma segunda campanha."),
        ("Notificações não aparecem", "Abra o painel, confirme a conta ativa e sincronize a interface."),
        ("Nome incorreto", "Edite o contato manualmente; o histórico não é recriado."),
        ("Contato duplicado", "Use o telefone normalizado para localizar e editar o cadastro existente."),
    ], [5.4, 9.8])
    if (ASSETS / "desconectado-sanitizada.png").exists():
        add_picture(doc, ASSETS / "desconectado-sanitizada.png", 16.7, "Exemplo visual de uma conta desconectada")

    add_heading(doc, "13. Checklist antes de publicar", 1)
    for item in [
        "O slot e a cidade estão corretos.",
        "O WhatsApp está verde e conectado.",
        "Os contatos ou grupos foram conferidos.",
        "A mensagem foi revisada, incluindo link e mídia.",
        "A quantidade de destinatários está correta.",
        "O operador sabe onde acompanhar a fila e as falhas.",
        "Nenhuma campanha duplicada foi criada para compensar uma fila temporariamente parada.",
    ]:
        add_bullet(doc, item)

    add_heading(doc, "Resumo para o operador", 1)
    add_text(doc, "Conecte a conta, confirme o slot, prepare o público, revise a mensagem e acompanhe a fila. Em caso de perda de conexão, aguarde a recuperação automática: o sistema preserva o ponto da campanha e evita duplicar destinatários já enviados.")
    add_text(doc, "Se o comportamento continuar diferente do esperado, registre o slot, horário aproximado, status exibido e número da campanha. Essas quatro informações ajudam a investigação sem expor telefones de clientes.")

    out = OUT / "Manual-Nexo-Ops-Operador.docx"
    doc.save(out)
    return out


if __name__ == "__main__":
    print(build_docx())
