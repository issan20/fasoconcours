(() => {
    const SOURCE_URL = 'assets/CONCOURS-BF.docx';
    let pages = [];
    let tocTree = [];
    let currentPage = 0;
    let previewMode = false;

    function escapeHtml(value) {
        return (value || '').replace(/[&<>"']/g, character => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#039;'
        }[character]));
    }

    function parseDocxHtml(html) {
        const container = document.createElement('div');
        container.innerHTML = html.replace(
            /Ce livre que vous tenez entre les mains/i,
            'Le contenu de cette formation'
        );

        const normalizeLists = root => {
            let didChange = true;
            while (didChange) {
                didChange = false;
                Array.from(root.querySelectorAll('li')).reverse().forEach(item => {
                    const nestedLists = Array.from(item.children).filter(child => ['UL', 'OL'].includes(child.tagName));
                    const ownContent = Array.from(item.childNodes).filter(node =>
                        !(node.nodeType === Node.ELEMENT_NODE && ['UL', 'OL'].includes(node.tagName))
                    );
                    const hasText = ownContent.some(node => (node.textContent || '').trim());
                    const hasMedia = ownContent.some(node =>
                        node.nodeType === Node.ELEMENT_NODE && node.querySelector('img, table, video, audio')
                    );

                    if (nestedLists.length && !hasText && !hasMedia) {
                        const fragment = document.createDocumentFragment();
                        nestedLists.forEach(list => {
                            while (list.firstChild) fragment.appendChild(list.firstChild);
                        });
                        item.replaceWith(fragment);
                        didChange = true;
                    } else if (!nestedLists.length && !hasText && !hasMedia) {
                        const parentList = item.parentElement;
                        item.remove();
                        if (parentList && !parentList.querySelector('li')) parentList.remove();
                        didChange = true;
                    }
                });
            }
        };
        normalizeLists(container);

        // 1. Extraire et indexer toutes les notes de bas de page
        const footnotesMap = new Map();
        container.querySelectorAll('li[id^="footnote-"]').forEach(li => {
            const backLink = li.querySelector('a[href^="#footnote-ref-"]');
            if (backLink) {
                backLink.classList.add('footnote-backref');
                backLink.setAttribute('title', 'Revenir au texte');
                backLink.setAttribute('aria-label', 'Revenir au texte');
                backLink.innerHTML = '&#8617;';
            }
            footnotesMap.set(li.id, li.innerHTML);
        });

        // Supprimer la liste globale des notes pour ne pas la traiter comme un bloc de contenu
        container.querySelectorAll('ol').forEach(ol => {
            if (ol.querySelector('li[id^="footnote-"]')) {
                ol.remove();
            }
        });

        const blocks = Array.from(container.children).filter(element => (element.textContent || '').trim() || element.tagName === 'TABLE');
        const documentOrder = [];
        let currentPart = null;
        let currentSection = null;
        let hasStarted = false;
        let hasReachedTableOfContents = false;

        const finishSection = () => {
            if (!currentSection) return;
            if (currentSection.part) {
                currentSection.part.sections.push(currentSection);
            } else {
                documentOrder.push({ type: 'section', section: currentSection });
            }
            currentSection = null;
        };

        blocks.forEach(block => {
            const tagName = block.tagName.toUpperCase();
            const blockTitle = (block.textContent || '').replace(/\s+/g, ' ').trim();
            const partMatch = blockTitle.match(/^PART(?:IE|IES)[\s\u00a0]+(VIII|VII|VI|III|II|IV|IX|V|I|\d+)[\s\u00a0]*[:：-]?[\s\u00a0]*(.*)$/i);

            if (/^TABLES?\s+DES\s+MATI[EÈ]RES/i.test(blockTitle)) {
                hasReachedTableOfContents = true;
                return;
            }
            if (hasReachedTableOfContents) return;
            if (!hasStarted) {
                if (tagName === 'H1' && /AVANT-PROPOS/i.test(blockTitle)) {
                    hasStarted = true;
                } else {
                    return;
                }
            }
            if (/^À?\s*SAVOIR\s*:?[\s]*$/i.test(blockTitle)) return;

            if (partMatch) {
                finishSection();
                const partNumber = partMatch[1].toUpperCase();
                const partTitles = {
                    I: 'PARTIE I : CONNAITRE LE BURKINA FASO',
                    II: "PARTIE II : CONNAITRE L'AFRIQUE",
                    III: 'PARTIE III : CONNAITRE LE RESTE DU MONDE'
                };
                const partIds = { I: 'burkina', II: 'afrique', III: 'monde' };
                currentPart = {
                    number: partNumber,
                    id: partIds[partNumber] || `partie-${partNumber.toLowerCase()}`,
                    title: partTitles[partNumber] || `PARTIE ${partNumber} : ${partMatch[2].trim()}`,
                    sections: []
                };
                documentOrder.push({ type: 'part', part: currentPart });
                return;
            }

            const isFootballSubsection = tagName === 'H1'
                && blockTitle.toUpperCase() === 'FOOTBALL'
                && currentSection
                && currentSection.title.toUpperCase() === 'SPORT AU BURKINA FASO';
            if (isFootballSubsection) {
                currentSection.blocks.push('<h2>FOOTBALL</h2>');
                return;
            }

            const isPartThreeChapter = currentPart
                && currentPart.number === 'III'
                && tagName === 'H2'
                && (!currentSection || currentSection.headingLevel === 'H2');
            if (tagName === 'H1' || isPartThreeChapter) {
                finishSection();
                const isSupplementary = tagName === 'H1'
                    && (/GLOSSAIRE/i.test(blockTitle)
                        || /LISTE CHRONOLOGIQUE DES INVENTIONS/i.test(blockTitle)
                        || /AVANT-PROPOS/i.test(blockTitle));
                currentSection = {
                    title: blockTitle,
                    blocks: [],
                    part: currentPart,
                    headingLevel: tagName,
                    kind: isSupplementary ? 'supplementary' : 'chapter'
                };
                return;
            }

            if (currentSection) {
                currentSection.blocks.push(block.tagName === 'TABLE'
                    ? `<div class="formation-table-wrapper">${block.outerHTML}</div>`
                    : block.outerHTML);
            }
        });
        finishSection();

        // 2. Transformer chaque chapitre en :
        //    - Une page unique pour le titre et la présentation du chapitre
        //    - Une page unique pour chaque leçon avec ses sous-titres et son contenu
        let chapterCounter = 0;
        const generatedPages = [];
        const generatedToc = [];

        const footnotesBuilder = htmlContent => {
            const refIds = [];
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = htmlContent;
            tempDiv.querySelectorAll('a[href^="#footnote-"]').forEach(refLink => {
                const fnId = (refLink.getAttribute('href') || '').replace('#', '');
                if (footnotesMap.has(fnId) && !refIds.includes(fnId)) refIds.push(fnId);
            });
            if (!refIds.length) return '';
            return `
                <div class="formation-footnotes">
                    <hr class="formation-footnotes-separator">
                    <h4 class="formation-footnotes-title">Notes de bas de page</h4>
                    <ol class="formation-footnotes-list">
                        ${refIds.map(fnId => `<li id="${fnId}">${footnotesMap.get(fnId)}</li>`).join('')}
                    </ol>
                </div>
            `;
        };

        const getHtmlText = value => {
            const temp = document.createElement('div');
            temp.innerHTML = value;
            return (temp.textContent || '').replace(/\s+/g, ' ').trim();
        };

        const splitAtHeading = (blocks, headingTag) => {
            const introBlocks = [];
            const entries = [];
            let currentEntry = null;
            blocks.forEach(blockHtml => {
                const tagMatch = blockHtml.match(/^<([a-z0-9]+)/i);
                const tagName = tagMatch ? tagMatch[1].toUpperCase() : 'DIV';
                if (tagName === headingTag) {
                    if (currentEntry) entries.push(currentEntry);
                    currentEntry = {
                        title: getHtmlText(blockHtml).replace(/\[\d+\]/g, '').trim(),
                        blocks: []
                    };
                } else if (currentEntry) {
                    currentEntry.blocks.push(blockHtml);
                } else {
                    introBlocks.push(blockHtml);
                }
            });
            if (currentEntry) entries.push(currentEntry);
            return { introBlocks, entries };
        };

        const splitSections = (section, headingTag) => {
            const split = splitAtHeading(section.blocks, headingTag);
            if (/SPORT EN AFRIQUE/i.test(section.title)) {
                const nestedHeadings = splitAtHeading(section.blocks, 'H3');
                const allHeadings = split.entries;
                nestedHeadings.entries.forEach(entry => {
                    if (!allHeadings.some(existing => existing.title === entry.title)) {
                        allHeadings.push(entry);
                    }
                });
                allHeadings.sort((a, b) => section.blocks.findIndex(block => block.includes(a.title)) - section.blocks.findIndex(block => block.includes(b.title)));
                return { introBlocks: split.introBlocks, entries: allHeadings };
            }
            return split;
        };

        const buildSection = section => {
            const isSupplementary = section.kind === 'supplementary';
            const isGlossary = /GLOSSAIRE/i.test(section.title);
            if (!isSupplementary) chapterCounter++;
            const chapterLabel = isSupplementary
                ? (isGlossary ? 'Glossaire' : (/AVANT-PROPOS/i.test(section.title) ? 'Avant-propos' : 'Information complémentaire'))
                : `Chapitre ${chapterCounter}`;
            const chapterFullName = isSupplementary
                ? section.title
                : `Chapitre ${chapterCounter} : ${section.title}`;
            const split = splitSections(section, section.headingLevel === 'H2' ? 'H3' : 'H2');
            const introHtml = split.introBlocks.join('');
            const coverPageIndex = generatedPages.length;
            const tocSection = {
                kind: isSupplementary ? 'supplementary' : 'chapter',
                title: chapterFullName,
                chapterLabel,
                pageIndex: coverPageIndex,
                children: []
            };
            const hasSupplementaryEntries = isGlossary && split.entries.length > 0;

            if (isSupplementary && !hasSupplementaryEntries) {
                const bodyHtml = section.blocks.join('');
                generatedPages.push({
                    pageIndex: coverPageIndex,
                    type: 'supplementary',
                    chapterLabel,
                    chapterFullName,
                    pageTitle: section.title,
                    html: `
                        <div class="chapter-cover-card standalone-unit">
                            <span class="chapter-cover-badge">${escapeHtml(chapterLabel)}</span>
                            <h1 class="chapter-cover-title">${escapeHtml(section.title)}</h1>
                        </div>
                        <div class="lesson-content-body">${bodyHtml}</div>
                        ${footnotesBuilder(bodyHtml)}
                    `,
                    contentSearchText: `${section.title} ${bodyHtml}`.replace(/<[^>]+>/g, ' ')
                });
                return tocSection;
            }

            let entries = split.entries;
            const tocGroups = [];
            if (/SPORT EN AFRIQUE/i.test(section.title)) {
                let activeGroup = null;
                const sportEntries = [];
                entries.forEach(entry => {
                    const normalizedTitle = entry.title.toLocaleUpperCase('fr');
                    if (normalizedTitle === 'LE FOOTBALL EN AFRIQUE') {
                        activeGroup = { kind: 'group', title: entry.title, children: [] };
                        tocGroups.push(activeGroup);
                    } else if (normalizedTitle === 'LES AUTRES SPORTS') {
                        activeGroup = null;
                        sportEntries.push(entry);
                    } else {
                        if (activeGroup) entry.tocGroup = activeGroup.title;
                        sportEntries.push(entry);
                    }
                });
                entries = sportEntries;
                tocSection.children.push(...tocGroups);
            }

            const firstEntryPage = coverPageIndex + 1;
            const cardsHtml = entries.map((entry, index) => `
                <button type="button" class="chapter-lesson-card" data-page="${firstEntryPage + index}">
                    ${isSupplementary ? '' : `<span class="lesson-card-num">Leçon ${index + 1}</span>`}
                    <span class="lesson-card-name">${escapeHtml(entry.title)}</span>
                    <span class="lesson-card-arrow">→</span>
                </button>
            `).join('');
            const sectionTitle = isSupplementary
                ? 'Éléments complémentaires'
                : `Au programme de ce chapitre (${entries.length} leçons)`;
            const startButton = !isSupplementary && entries.length
                ? `<button type="button" class="chapter-start-btn" data-page="${firstEntryPage}">Commencer la Leçon 1 : ${escapeHtml(entries[0].title)} →</button>`
                : '';

            generatedPages.push({
                pageIndex: coverPageIndex,
                type: isSupplementary ? 'supplementary' : 'chapter_cover',
                chapterLabel,
                chapterFullName,
                pageTitle: chapterFullName,
                html: `
                    <div class="chapter-cover-card">
                        <span class="chapter-cover-badge">${escapeHtml(chapterLabel)}</span>
                        <h1 class="chapter-cover-title">${escapeHtml(section.title)}</h1>
                        ${introHtml ? `<div class="chapter-cover-intro">${introHtml}${footnotesBuilder(introHtml)}</div>` : ''}
                        ${entries.length ? `
                            <div class="chapter-lessons-box">
                                <h3 class="chapter-lessons-box-title">${sectionTitle}</h3>
                                <div class="chapter-lessons-list">${cardsHtml}</div>
                                ${startButton}
                            </div>
                        ` : ''}
                    </div>
                `,
                contentSearchText: `${section.title} ${introHtml}`.replace(/<[^>]+>/g, ' ')
            });

            entries.forEach((entry, index) => {
                const lessonNumber = index + 1;
                const bodyHtml = entry.blocks.join('');
                const pageIndex = generatedPages.length;
                const footnotesHtml = footnotesBuilder(bodyHtml);
                generatedPages.push({
                    pageIndex,
                    type: isSupplementary ? 'supplementary_item' : 'lesson',
                    chapterLabel,
                    chapterFullName,
                    lessonNumber,
                    lessonTotal: entries.length,
                    lessonTitle: entry.title,
                    pageTitle: isSupplementary
                        ? `${section.title} • ${entry.title}`
                        : `${chapterLabel} • Leçon ${lessonNumber} : ${entry.title}`,
                    html: `
                        <div class="lesson-header-box">
                            <div class="lesson-chapter-parent">${escapeHtml(chapterFullName)}</div>
                            ${isSupplementary ? '' : `<span class="lesson-badge">Leçon ${lessonNumber} sur ${entries.length}</span>`}
                            <h2 class="lesson-title">${escapeHtml(entry.title)}</h2>
                        </div>
                        <div class="lesson-content-body">${bodyHtml}</div>
                        ${footnotesHtml}
                    `,
                    contentSearchText: `${entry.title} ${bodyHtml}`.replace(/<[^>]+>/g, ' ')
                });
                const tocEntry = {
                    kind: isSupplementary ? 'supplementary_item' : 'lesson',
                    title: entry.title,
                    pageIndex,
                    number: isSupplementary ? null : lessonNumber
                };
                const tocGroup = entry.tocGroup
                    ? tocGroups.find(group => group.title === entry.tocGroup)
                    : null;
                (tocGroup ? tocGroup.children : tocSection.children).push(tocEntry);
            });

            return tocSection;
        };

        documentOrder.forEach(item => {
            if (item.type === 'section') {
                const tocSection = buildSection(item.section);
                if (item.section.part) generatedToc.push(tocSection);
                return;
            }

            const part = item.part;
            const pageIndex = generatedPages.length;
            const tocPart = {
                kind: 'part',
                id: part.id,
                title: part.title,
                chapterLabel: part.title,
                pageIndex,
                children: []
            };
            generatedToc.push(tocPart);
            generatedPages.push({
                pageIndex,
                type: 'part_cover',
                chapterLabel: part.title,
                chapterFullName: part.title,
                pageTitle: part.title,
                html: '',
                contentSearchText: part.title
            });

            part.sections.forEach(section => tocPart.children.push(buildSection(section)));

            const cardsHtml = tocPart.children.map(child => {
                const cardTitle = child.kind === 'chapter'
                    ? child.title.replace(/^Chapitre \d+\s*:\s*/, '')
                    : child.title;
                return `
                    <button type="button" class="chapter-lesson-card" data-page="${child.pageIndex}">
                        ${child.kind === 'chapter' ? `<span class="lesson-card-num">${escapeHtml(child.chapterLabel)}</span>` : ''}
                        <span class="lesson-card-name">${escapeHtml(cardTitle)}</span>
                        <span class="lesson-card-arrow">→</span>
                    </button>
                `;
            }).join('');
            generatedPages[pageIndex].html = `
                <div class="chapter-cover-card">
                    <span class="chapter-cover-badge">Formation</span>
                    <h1 class="chapter-cover-title">${escapeHtml(part.title)}</h1>
                    <div class="chapter-lessons-box">
                        <h3 class="chapter-lessons-box-title">Chapitres et informations complémentaires</h3>
                        <div class="chapter-lessons-list">${cardsHtml}</div>
                    </div>
                </div>
            `;
            generatedPages[pageIndex].contentSearchText = `${part.title} ${tocPart.children.map(child => child.title).join(' ')}`;
        });

        generatedPages.forEach(page => {
            if (page.type === 'lesson') {
                const chapterPages = generatedPages.filter(candidate => candidate.chapterFullName === page.chapterFullName);
                const lessonIndex = chapterPages.findIndex(candidate => candidate.pageIndex === page.pageIndex);
                const coverPageIndex = chapterPages.find(candidate => candidate.type === 'chapter_cover').pageIndex;
                const previousPageIndex = lessonIndex > 1 ? chapterPages[lessonIndex - 1].pageIndex : coverPageIndex;
                const hasNextLesson = lessonIndex < chapterPages.length - 1;
                const nextPageIndex = hasNextLesson ? chapterPages[lessonIndex + 1].pageIndex : page.pageIndex + 1;
                const previousLabel = lessonIndex > 1 ? `← Leçon ${page.lessonNumber - 1}` : '← Présentation du chapitre';
                const nextLabel = hasNextLesson
                    ? `Leçon ${page.lessonNumber + 1} : ${escapeHtml(chapterPages[lessonIndex + 1].lessonTitle)} →`
                    : 'Chapitre suivant →';
                page.html += `
                    <div class="lesson-footer-nav">
                        <button type="button" class="lesson-nav-btn prev" data-page="${previousPageIndex}">${previousLabel}</button>
                        <button type="button" class="lesson-nav-btn next" data-page="${nextPageIndex}">${nextLabel}</button>
                    </div>
                `;
            }
        });

        return { pages: generatedPages, tocTree: generatedToc };
    }

    function normalizeFrenchText(value) {
        return (value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function createDiscourseTimeTable() {
        const wrapper = document.createElement('div');
        wrapper.className = 'formation-table-wrapper';
        wrapper.innerHTML = `
            <table class="formation-discours-time-table">
                <thead>
                    <tr>
                        <th scope="col">Temps du verbe introducteur</th>
                        <th scope="col">Temps du verbe au discours direct</th>
                        <th scope="col">Transformation au discours indirect</th>
                        <th scope="col">Exemples</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td rowspan="6">
                            <strong>LES TEMPS DU PASSÉ</strong>
                            <ul>
                                <li>Imparfait</li>
                                <li>Passé simple</li>
                                <li>Passé composé</li>
                                <li>Plus-que-parfait</li>
                                <li>Passé antérieur</li>
                            </ul>
                        </td>
                        <td>Présent, imparfait</td>
                        <td>Imparfait</td>
                        <td>
                            <p>La fille déclara : « Je veux une poupée. »</p>
                            <p>La fille déclara qu’elle voulait une poupée.</p>
                        </td>
                    </tr>
                    <tr>
                        <td>
                            <ul>
                                <li>Passé simple</li>
                                <li>Passé composé</li>
                                <li>Plus-que-parfait</li>
                                <li>Passé antérieur</li>
                            </ul>
                        </td>
                        <td>Plus-que-parfait</td>
                        <td>
                            <p>« Il prit son cahier et s’en alla », répondit-elle.</p>
                            <p>Elle répondit qu’il avait pris son cahier et s’en était allé.</p>
                        </td>
                    </tr>
                    <tr>
                        <td>Futur simple</td>
                        <td>Conditionnel présent</td>
                        <td>« Je serai présent, dit-il, mais je serai accompagné. »</td>
                    </tr>
                    <tr>
                        <td>Futur antérieur</td>
                        <td>Conditionnel passé</td>
                        <td>Il dit qu’il serait présent, mais qu’il serait accompagné.</td>
                    </tr>
                    <tr>
                        <td>Subjonctif présent</td>
                        <td>Subjonctif imparfait (soutenu)</td>
                        <td>Le roi ordonna « Qu’on le fasse venir et qu’il soit décapité. »</td>
                    </tr>
                    <tr>
                        <td>Subjonctif passé</td>
                        <td>Subjonctif plus-que-parfait (soutenu)</td>
                        <td>Le roi ordonna qu’on le fît venir et qu’il fût décapité.</td>
                    </tr>
                </tbody>
            </table>
        `;
        return wrapper;
    }

    function restoreDiscourseTimeTable(container) {
        const children = Array.from(container.children);
        const start = children.find(child =>
            child.tagName === 'P' && /^Temps du verbe\b/i.test(normalizeFrenchText(child.textContent))
        );
        const end = children.find(child =>
            child.tagName === 'P' && /^3\.\s*La modification des adverbes\b/i.test(normalizeFrenchText(child.textContent))
        );
        if (!start || !end || start === end) return;

        const table = createDiscourseTimeTable();
        let current = start;
        while (current && current !== end) {
            const next = current.nextSibling;
            current.remove();
            current = next;
        }
        container.insertBefore(table, end);
    }

    function correctDiscourseAdverbTableHeading(container) {
        const row = Array.from(container.querySelectorAll('table tr')).find(candidate => {
            const cells = Array.from(candidate.cells);
            return cells.length > 1
                && /^Discours direct$/i.test(normalizeFrenchText(cells[0].textContent))
                && /^Transformation au direct indirect$/i.test(normalizeFrenchText(cells[1].textContent));
        });
        if (!row) return;

        const heading = row.cells[1].querySelector('strong') || row.cells[1];
        heading.textContent = 'Transformation au discours indirect';
    }

    function isAnalysisLabel(value) {
        return /^(?:prop\s*\.|g\s*\.\s*(?:n\s*\.|verbal\b)|sujet\b|attribut\b|compl[eé]ment\b)/i.test(value);
    }

    function getAnalysisLabelParts(span) {
        const segments = (span.textContent || '')
            .replace(/\u00a0/g, ' ')
            .split(/\s{2,}/)
            .map(segment => segment.trim())
            .filter(Boolean);
        const labels = [];

        segments.forEach(segment => {
            if (/^[.,;:]+$/.test(segment)) {
                if (labels.length) labels[labels.length - 1] += segment;
            } else if (isAnalysisLabel(segment)) {
                labels.push(segment);
            } else if (labels.length) {
                labels[labels.length - 1] += ` ${segment}`;
            }
        });

        return labels;
    }

    function collectPropositionAnalysisEvents(node, events) {
        Array.from(node.childNodes).forEach(child => {
            if (child.nodeType !== Node.ELEMENT_NODE) return;

            if (child.tagName === 'U') {
                const text = normalizeFrenchText(child.textContent);
                if (text.length >= 5) events.push({ type: 'proposition', element: child });
                return;
            }

            if (child.tagName === 'SPAN' && /font-size\s*:\s*10pt/i.test(child.getAttribute('style') || '')) {
                getAnalysisLabelParts(child).forEach(text => {
                    events.push({ type: 'analysis', element: child, text });
                });
                return;
            }

            collectPropositionAnalysisEvents(child, events);
        });
    }

    function areAdjacentPropositions(propositions) {
        for (let index = 1; index < propositions.length; index++) {
            const range = document.createRange();
            range.setStartAfter(propositions[index - 1].element);
            range.setEndBefore(propositions[index].element);
            if (/\S/.test(range.toString())) return false;
        }
        return true;
    }

    function wrapPropositionWithAnalysis(propositions, analysisText) {
        const range = document.createRange();
        range.setStartBefore(propositions[0].element);
        range.setEndAfter(propositions[propositions.length - 1].element);

        const wrapper = document.createElement('span');
        wrapper.className = 'formation-proposition-analysis';
        const propositionText = document.createElement('span');
        propositionText.className = 'formation-proposition-text';
        propositionText.appendChild(range.extractContents());
        wrapper.appendChild(propositionText);

        const analysis = document.createElement('span');
        analysis.className = 'formation-analysis-label';
        analysis.textContent = analysisText;
        wrapper.appendChild(analysis);
        range.insertNode(wrapper);
    }

    function alignPropositionAnalyses(container) {
        const paragraphs = Array.from(container.querySelectorAll('p'));
        let pendingPropositions = [];
        const analysisSources = new Set();

        paragraphs.forEach(paragraph => {
            const events = [];
            collectPropositionAnalysisEvents(paragraph, events);
            const labelsInParagraph = events.filter(event => event.type === 'analysis').length;
            const currentPropositions = [];

            events.forEach(event => {
                if (event.type === 'proposition') {
                    const proposition = { element: event.element, paragraph };
                    pendingPropositions.push(proposition);
                    currentPropositions.push(proposition);
                    return;
                }

                analysisSources.add(event.element);
                if (!pendingPropositions.length) return;

                let matchedPropositions;
                if (labelsInParagraph === 1
                    && pendingPropositions.length > 1
                    && pendingPropositions.every(proposition => proposition.paragraph === pendingPropositions[0].paragraph)
                    && areAdjacentPropositions(pendingPropositions)) {
                    matchedPropositions = pendingPropositions.splice(0);
                } else {
                    matchedPropositions = [pendingPropositions.shift()];
                }
                wrapPropositionWithAnalysis(matchedPropositions, event.text);
            });

            pendingPropositions = currentPropositions.filter(proposition =>
                pendingPropositions.includes(proposition)
            );
        });

        analysisSources.forEach(span => span.remove());
        paragraphs.forEach(paragraph => {
            Array.from(paragraph.querySelectorAll('*')).reverse().forEach(element => {
                if (element.closest('.formation-proposition-text')) return;
                if (!element.textContent.trim()
                    && !element.querySelector('.formation-proposition-analysis, br, img, table')) {
                    element.remove();
                }
            });

            let lastNode = paragraph.lastChild;
            while (lastNode && lastNode.nodeType === Node.TEXT_NODE && !lastNode.textContent.trim()) {
                const previousNode = lastNode.previousSibling;
                lastNode.remove();
                lastNode = previousNode;
            }
            if (lastNode
                && lastNode.nodeType === Node.ELEMENT_NODE
                && !lastNode.classList.contains('formation-proposition-analysis')
                && /^[.,;:]+$/.test(normalizeFrenchText(lastNode.textContent))) {
                lastNode.remove();
            }

            if (!paragraph.textContent.trim()
                || /^[.,;:]+$/.test(normalizeFrenchText(paragraph.textContent))) {
                paragraph.remove();
            }
        });
    }

    function prepareFrenchLessonHtml(part, lesson) {
        const container = document.createElement('div');
        container.innerHTML = lesson.html;

        if (part.id === 'grammaire' && /DISCOURS RAPPORTE/i.test(lesson.title)) {
            restoreDiscourseTimeTable(container);
            correctDiscourseAdverbTableHeading(container);
        }

        if (part.id === 'grammaire'
            && /PHRASE SIMPLE ET LA PHRASE COMPLEXE|PROPOSI.*SUBORDONNE/i.test(lesson.title)) {
            alignPropositionAnalyses(container);
        }

        return container.innerHTML;
    }

    function parseFrenchFormation(data) {
        const sourceParts = data.parts || data.Parts;
        if (!Array.isArray(sourceParts) || sourceParts.length !== 4) {
            throw new Error('Les quatre parties de la formation française sont introuvables.');
        }

        const parts = sourceParts.map(part => {
            const lessons = part.lessons || part.Lessons;
            return {
                id: part.id || part.Id,
                title: part.title || part.Title,
                lessons: Array.isArray(lessons)
                    ? lessons.map(lesson => ({
                        title: lesson.title || lesson.Title,
                        html: lesson.html || lesson.Html
                    })).filter(lesson => !/^(?:APPLICATION|EXERCICE(?:S)?)(?:\s|$)/i.test(lesson.title.trim()))
                    : []
            };
        });
        const generatedPages = [];
        const generatedToc = [];
        const partNavigation = [];

        parts.forEach(part => {
            if (!Array.isArray(part.lessons) || !part.lessons.length) {
                throw new Error(`Aucune leçon n'est disponible pour la partie ${part.title}.`);
            }

            const coverPageIndex = generatedPages.length;
            const tocPart = {
                kind: 'part',
                id: part.id,
                title: part.title,
                chapterLabel: `Partie ${part.title}`,
                pageIndex: coverPageIndex,
                children: []
            };
            const lessonPages = [];
            generatedPages.push({
                pageIndex: coverPageIndex,
                type: 'chapter_cover',
                chapterLabel: `Partie ${part.title}`,
                chapterFullName: part.title,
                pageTitle: part.title,
                html: '',
                contentSearchText: `${part.title} ${part.lessons.map(lesson => lesson.title).join(' ')}`
            });

            part.lessons.forEach((lesson, index) => {
                const pageIndex = generatedPages.length;
                const lessonHtml = prepareFrenchLessonHtml(part, lesson);
                const lessonContentClass = part.id === 'conjugaison'
                    ? 'lesson-content-body formation-conjugaison'
                    : 'lesson-content-body';
                const textContent = document.createElement('div');
                textContent.innerHTML = lessonHtml;
                generatedPages.push({
                    pageIndex,
                    type: 'french_lesson',
                    chapterLabel: part.title,
                    chapterFullName: part.title,
                    lessonNumber: index + 1,
                    lessonTotal: part.lessons.length,
                    lessonTitle: lesson.title,
                    pageTitle: `${part.title} • Leçon ${index + 1} : ${lesson.title}`,
                    html: `
                        <div class="lesson-header-box">
                            <div class="lesson-chapter-parent">${escapeHtml(part.title)}</div>
                            <span class="lesson-badge">Leçon ${index + 1} sur ${part.lessons.length}</span>
                            <h2 class="lesson-title">${escapeHtml(lesson.title)}</h2>
                        </div>
                        <div class="${lessonContentClass}">${lessonHtml}</div>
                    `,
                    contentSearchText: `${lesson.title} ${textContent.textContent || ''}`
                });
                lessonPages.push(pageIndex);
                tocPart.children.push({
                    kind: 'lesson',
                    title: lesson.title,
                    pageIndex,
                    number: index + 1
                });
            });

            const cardsHtml = part.lessons.map((lesson, index) => `
                <button type="button" class="chapter-lesson-card" data-page="${lessonPages[index]}">
                    <span class="lesson-card-num">Leçon ${index + 1}</span>
                    <span class="lesson-card-name">${escapeHtml(lesson.title)}</span>
                    <span class="lesson-card-arrow">→</span>
                </button>
            `).join('');
            generatedPages[coverPageIndex].html = `
                <div class="chapter-cover-card">
                    <span class="chapter-cover-badge">Partie</span>
                    <h1 class="chapter-cover-title">${escapeHtml(part.title)}</h1>
                    <div class="chapter-lessons-box">
                        <h3 class="chapter-lessons-box-title">Au programme (${part.lessons.length} leçons)</h3>
                        <div class="chapter-lessons-list">${cardsHtml}</div>
                    </div>
                </div>
            `;
            generatedToc.push(tocPart);
            partNavigation.push({ coverPageIndex, lessonPages });
        });

        partNavigation.forEach((part, partIndex) => {
            part.lessonPages.forEach((pageIndex, lessonIndex) => {
                const page = generatedPages[pageIndex];
                const previousPage = lessonIndex > 0
                    ? part.lessonPages[lessonIndex - 1]
                    : part.coverPageIndex;
                const hasNextLesson = lessonIndex < part.lessonPages.length - 1;
                const nextPage = hasNextLesson
                    ? part.lessonPages[lessonIndex + 1]
                    : (partNavigation[partIndex + 1]?.coverPageIndex ?? pageIndex);
                const nextLabel = hasNextLesson
                    ? `Leçon ${page.lessonNumber + 1} : ${escapeHtml(generatedPages[nextPage].lessonTitle)} →`
                    : (partIndex < partNavigation.length - 1 ? 'Partie suivante →' : 'Fin de la formation');
                page.html += `
                    <div class="lesson-footer-nav">
                        <button type="button" class="lesson-nav-btn prev" data-page="${previousPage}">← ${lessonIndex > 0 ? `Leçon ${page.lessonNumber - 1}` : 'Présentation de la partie'}</button>
                        <button type="button" class="lesson-nav-btn next" data-page="${nextPage}" ${partIndex === partNavigation.length - 1 && !hasNextLesson ? 'disabled' : ''}>${nextLabel}</button>
                    </div>
                `;
            });
        });

        return { pages: generatedPages, tocTree: generatedToc };
    }

    function addRubricLandingPage(parsed, title, categories) {
        parsed.pages.forEach(page => {
            page.pageIndex += 1;
            page.html = page.html.replace(/data-page="(\d+)"/g, (match, pageIndex) =>
                `data-page="${Number(pageIndex) + 1}"`);
        });

        const shiftTocPages = nodes => nodes.forEach(node => {
            node.pageIndex += 1;
            if (node.children) shiftTocPages(node.children);
        });
        shiftTocPages(parsed.tocTree);

        const cardsHtml = categories.map(category => {
            const part = parsed.tocTree.find(node => node.id === category.id);
            if (!part) throw new Error(`La sous-rubrique ${category.title} est introuvable.`);
            const partCover = parsed.pages.find(page => page.pageIndex === part.pageIndex);
            if (!partCover) throw new Error(`La page de la sous-rubrique ${category.title} est introuvable.`);
            partCover.html = `
                <button type="button" class="formation-subrubrique-back" data-page="0">← Retour aux sous-rubriques</button>
                ${partCover.html}
            `;
            return `
                <button type="button" class="rubrique-card formation-subrubrique-card" data-page="${part.pageIndex}">
                    <span class="rubrique-badge ready">Disponible</span>
                    <h2>${escapeHtml(category.title)}</h2>
                </button>
            `;
        }).join('');

        parsed.pages.unshift({
            pageIndex: 0,
            type: 'rubric_landing',
            chapterLabel: title,
            chapterFullName: title,
            pageTitle: title,
            html: `
                <div class="chapter-cover-card">
                    <span class="chapter-cover-badge">Formation</span>
                    <h1 class="chapter-cover-title">${escapeHtml(title)}</h1>
                    <p>Choisissez une sous-rubrique pour accéder à son contenu.</p>
                    <div class="rubriques-grid formation-subrubriques-grid">${cardsHtml}</div>
                </div>
            `,
            contentSearchText: `${title} ${categories.map(category => category.title).join(' ')}`
        });

        return parsed;
    }

    function getElements() {
        return {
            root: document.getElementById('formationWeb'),
            content: document.getElementById('formationPageContent'),
            pageInfo: document.getElementById('formationPageInfo'),
            previous: document.getElementById('formationPrevious'),
            next: document.getElementById('formationNext'),
            search: document.getElementById('formationSearch'),
            status: document.getElementById('formationStatus'),
            toc: document.getElementById('formationTocList'),
            layout: document.getElementById('formationLayout'),
            tocToggle: document.getElementById('formationTocToggle'),
            backdrop: document.getElementById('formationTocBackdrop')
        };
    }

    function buildTableOfContents() {
        const elements = getElements();
        if (!elements.toc || !tocTree.length) return;

        const renderNode = node => {
            const isLeaf = node.kind === 'lesson' || node.kind === 'supplementary_item';
            if (isLeaf || !node.children.length) {
                return `
                    <button type="button" class="toc-lesson-btn" data-page="${node.pageIndex}">
                        ${node.number ? `<span class="toc-les-num">L${node.number}</span>` : ''}
                        <span class="toc-les-title">${escapeHtml(node.title)}</span>
                    </button>
                `;
            }

            const isPart = node.kind === 'part';
            const isGroup = node.kind === 'group';
            const childContent = node.children.map(renderNode).join('');
            const presentationButton = isPart || isGroup ? '' : `
                <button type="button" class="toc-lesson-btn" data-page="${node.pageIndex}">
                    <span class="toc-les-title">Présentation</span>
                </button>
            `;
            const itemClass = isPart
                ? 'formation-toc-part-item'
                : (isGroup ? 'formation-toc-group-item' : 'formation-toc-chapter-node');
            const label = isPart ? 'Partie'
                : (isGroup ? 'Rubrique'
                    : (node.kind === 'chapter' ? node.chapterLabel : node.chapterLabel));
            const title = node.kind === 'chapter'
                ? node.title.replace(/^Chapitre \d+\s*:\s*/, '')
                : node.title;
            return `
                <details class="formation-toc-chapter-item ${itemClass}" ${isGroup ? '' : `data-cover-page="${node.pageIndex}"`}>
                    <summary class="toc-chapter-summary toc-chapter-btn ${isPart ? 'toc-part-summary' : (isGroup ? 'toc-group-summary' : 'toc-chapter-node-summary')}" ${isGroup ? '' : `data-page="${node.pageIndex}"`}>
                        <span class="toc-node-label">${escapeHtml(label)}</span>
                        <span class="toc-chap-title">${escapeHtml(title)}</span>
                    </summary>
                    <nav class="toc-lessons-sublist">
                        ${presentationButton}
                        ${childContent}
                    </nav>
                </details>
            `;
        };

        elements.toc.innerHTML = tocTree.map(renderNode).join('');

        elements.toc.querySelectorAll('summary[data-page]').forEach(summary => {
            summary.addEventListener('click', event => {
                event.preventDefault();
                const details = summary.parentElement;
                const wasOpen = details.open;
                showPage(Number(summary.dataset.page));
                details.open = !wasOpen;
            });
        });

        elements.toc.querySelectorAll('button[data-page]').forEach(btn => {
            btn.addEventListener('click', event => {
                event.stopPropagation();
                const targetPage = Number(btn.dataset.page);
                showPage(targetPage);
                if (window.innerWidth <= 768) {
                    setTocCollapsed(true);
                }
            });
        });
    }

    function setupFootnoteInteractions() {
        const elements = getElements();
        if (!elements.content) return;

        elements.content.querySelectorAll('a[href^="#footnote-"]').forEach(link => {
            link.addEventListener('click', (e) => {
                const targetId = link.getAttribute('href').replace('#', '');
                const targetEl = document.getElementById(targetId);
                if (targetEl) {
                    e.preventDefault();
                    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    targetEl.classList.remove('footnote-target-highlight');
                    void targetEl.offsetWidth;
                    targetEl.classList.add('footnote-target-highlight');
                    setTimeout(() => targetEl.classList.remove('footnote-target-highlight'), 2500);
                }
            });
        });

        elements.content.querySelectorAll('a[href^="#footnote-ref-"]').forEach(link => {
            link.addEventListener('click', (e) => {
                const targetId = link.getAttribute('href').replace('#', '');
                const targetEl = document.getElementById(targetId);
                if (targetEl) {
                    e.preventDefault();
                    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    targetEl.classList.remove('footnote-target-highlight');
                    void targetEl.offsetWidth;
                    targetEl.classList.add('footnote-target-highlight');
                    setTimeout(() => targetEl.classList.remove('footnote-target-highlight'), 2500);
                }
            });
        });
    }

    function showPage(pageIndex) {
        const elements = getElements();
        if (!elements.content || !pages.length) return;

        currentPage = Math.max(0, Math.min(pageIndex, pages.length - 1));
        const page = pages[currentPage];

        elements.content.innerHTML = page.html;

        // Mise à jour de l'indicateur de page
        if (page.type === 'chapter_cover') {
            elements.pageInfo.textContent = `${page.chapterFullName}`;
        } else if (page.type === 'lesson' || page.type === 'french_lesson') {
            elements.pageInfo.textContent = `${page.chapterLabel} • Leçon ${page.lessonNumber} / ${page.lessonTotal}`;
        } else if (page.type === 'supplementary_item') {
            elements.pageInfo.textContent = page.pageTitle;
        } else {
            elements.pageInfo.textContent = `${page.chapterLabel}`;
        }

        const isRubricLanding = page.type === 'rubric_landing';
        elements.previous.disabled = isRubricLanding || currentPage === 0;
        elements.next.disabled = isRubricLanding || currentPage === pages.length - 1;

        // Remonter en haut de page lors d'un changement de leçon
        window.scrollTo({ top: 0, behavior: 'smooth' });

        // Mise à jour de l'élément actif dans le sommaire
        if (elements.toc) {
            elements.toc.querySelectorAll('[data-page]').forEach(entry => {
                entry.classList.toggle('active', Number(entry.dataset.page) === currentPage);
            });
            elements.toc.querySelectorAll('details.formation-toc-chapter-item').forEach(details => {
                const hasActiveEntry = !!details.querySelector('[data-page].active');
                if (hasActiveEntry) details.open = true;
                if (details.classList.contains('formation-toc-group-item')) {
                    details.querySelector(':scope > summary').classList.toggle('active', hasActiveEntry);
                }
            });
        }

        // Réattacher les interactions de boutons dans le contenu (ex: cartes de leçons, bouton de départ et footer)
        elements.content.querySelectorAll('button[data-page]').forEach(btn => {
            btn.addEventListener('click', () => {
                showPage(Number(btn.dataset.page));
            });
        });

        // Réattacher les notes de bas de page
        setupFootnoteInteractions();

        history.replaceState(null, '', `#page-${currentPage + 1}`);
    }

    function setTocCollapsed(collapsed) {
        const elements = getElements();
        if (!elements.layout || !elements.tocToggle) return;

        elements.layout.classList.toggle('toc-collapsed', collapsed);
        elements.tocToggle.classList.toggle('is-collapsed', collapsed);
        elements.tocToggle.setAttribute('aria-expanded', String(!collapsed));
        elements.tocToggle.setAttribute('aria-label', collapsed ? 'Ouvrir le sommaire' : 'Fermer le sommaire');
        elements.tocToggle.setAttribute('title', collapsed ? 'Ouvrir le sommaire' : 'Fermer le sommaire');
        elements.tocToggle.innerHTML = collapsed ? '&#8250;' : '&#8249;';

        if (elements.backdrop) {
            elements.backdrop.classList.toggle('active', !collapsed && window.innerWidth <= 768);
        }

        // Positionnement dynamique du bouton flottant pour rester visible partout sur l'écran
        if (window.innerWidth > 768) {
            elements.tocToggle.style.left = collapsed ? '16px' : '295px';
            elements.tocToggle.style.top = '80px';
        } else {
            elements.tocToggle.style.left = collapsed ? '12px' : 'min(285px, 78vw)';
            elements.tocToggle.style.top = '72px';
        }
    }

    function searchPages(query) {
        const normalizedQuery = (query || '').trim().toLowerCase();
        if (!normalizedQuery) return;

        const foundIndex = pages.findIndex(page => (page.contentSearchText || '').toLowerCase().includes(normalizedQuery));
        if (foundIndex === -1) {
            getElements().status.textContent = 'Aucun résultat trouvé dans la formation.';
            return;
        }

        getElements().status.textContent = `Résultat trouvé dans : ${pages[foundIndex].pageTitle}`;
        showPage(foundIndex);
    }

    async function loadFrenchFormation() {
        const elements = getElements();
        const isLocalFile = window.location.protocol === 'file:';

        try {
            const response = await fetch('assets/francais-formation.json', { cache: 'no-cache' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            const parsed = addRubricLandingPage(parseFrenchFormation(data), 'FRANÇAIS', [
                { id: 'grammaire', title: 'GRAMMAIRE' },
                { id: 'orthographe', title: 'ORTHOGRAPHE' },
                { id: 'conjugaison', title: 'CONJUGAISON' },
                { id: 'vocabulaire', title: 'VOCABULAIRE' }
            ]);
            pages = parsed.pages;
            tocTree = parsed.tocTree;

            const requestedPart = new URLSearchParams(window.location.search).get('part');
            const selectedPart = requestedPart
                ? tocTree.find(part => part.id === requestedPart)
                : null;
            if (requestedPart && !selectedPart) throw new Error('La partie demandée n’existe pas.');

            const readerTitle = document.getElementById('formationReaderTitle');
            if (readerTitle) readerTitle.textContent = 'Se former en français';
            document.title = 'Formation de français - FasoConcours';

            buildTableOfContents();
            elements.status.textContent = '';
            const requestedPage = Number(window.location.hash.replace('#page-', '')) - 1;
            showPage(Number.isInteger(requestedPage) && requestedPage >= 0 && requestedPage < pages.length
                ? requestedPage
                : (selectedPart ? selectedPart.pageIndex : 0));
        } catch (error) {
            console.error('Erreur détaillée de chargement de la formation française:', error);
            elements.status.textContent = isLocalFile
                ? 'La formation doit être ouverte depuis un serveur web.'
                : 'Impossible de charger le contenu de la formation française.';
            elements.content.innerHTML = isLocalFile
                ? '<p class="formation-error">Ouvrez ce projet avec un serveur local (Live Server ou Python) puis rechargez la page.</p>'
                : `<p class="formation-error">Le contenu est momentanément indisponible. Rechargez la page et réessayez.<br><small style="font-weight:normal;opacity:0.85;">Détail : ${escapeHtml(error.message || String(error))}</small></p>`;
        }
    }

    async function loadFormation(options = {}) {
        const elements = getElements();
        if (!elements.root || !elements.content) return;

        previewMode = Boolean(options.preview);
        const isMobile = window.innerWidth <= 768;
        setTocCollapsed(isMobile);

        const fullContent = document.getElementById('fullContent');
        if (fullContent) fullContent.style.display = 'block';

        elements.root.hidden = false;
        elements.status.textContent = '';
        elements.content.innerHTML = '<p class="formation-loading">Chargement des chapitres et des leçons...</p>';

        const params = new URLSearchParams(window.location.search);
        const section = params.get('section');
        if (section === 'francais') {
            await loadFrenchFormation();
            return;
        }

        try {
            const response = await fetch(SOURCE_URL, { cache: 'no-cache' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const arrayBuffer = await response.arrayBuffer();

            if (typeof mammoth === 'undefined') throw new Error('Mammoth.js indisponible');

            const result = await mammoth.convertToHtml({ arrayBuffer }, {
                styleMap: [
                    "p[style-name='heading 1'] => h1:fresh",
                    "p[style-name='Heading 1'] => h1:fresh",
                    "p[style-name='Titre 1'] => h1:fresh",
                    "p[style-name='Titre1'] => h1:fresh",
                    "p[style-name='heading 2'] => h2:fresh",
                    "p[style-name='Heading 2'] => h2:fresh",
                    "p[style-name='Titre 2'] => h2:fresh",
                    "p[style-name='Titre2'] => h2:fresh",
                    "p[style-name='heading 3'] => h3:fresh",
                    "p[style-name='Heading 3'] => h3:fresh",
                    "p[style-name='Titre 3'] => h3:fresh",
                    "p[style-name='Titre3'] => h3:fresh",
                    "p[style-name='heading 4'] => h4:fresh",
                    "p[style-name='Heading 4'] => h4:fresh",
                    "p[style-name='Titre 4'] => h4:fresh",
                    "p[style-name='Titre4'] => h4:fresh"
                ]
            });

            let parsed = parseDocxHtml(result.value);
            if (section === 'culture') {
                parsed = addRubricLandingPage(parsed, 'CULTURE GÉNÉRALE', [
                    { id: 'burkina', title: 'CONNAÎTRE LE BURKINA FASO' },
                    { id: 'afrique', title: "CONNAÎTRE L'AFRIQUE" },
                    { id: 'monde', title: 'CONNAÎTRE LE MONDE' }
                ]);
                const readerTitle = document.getElementById('formationReaderTitle');
                if (readerTitle) readerTitle.textContent = 'Culture générale';
                document.title = 'Formation en culture générale - FasoConcours';
            }
            pages = parsed.pages;
            tocTree = parsed.tocTree;

            if (previewMode) {
                pages = pages.slice(0, 10);
            }

            buildTableOfContents();
            elements.status.textContent = '';

            const requestedPart = section === 'culture' ? params.get('part') : null;
            const selectedPart = requestedPart
                ? tocTree.find(part => part.id === requestedPart)
                : null;
            if (requestedPart && !selectedPart) throw new Error('La sous-rubrique demandée n’existe pas.');

            const requestedPage = Number(window.location.hash.replace('#page-', '')) - 1;
            showPage(Number.isInteger(requestedPage) && requestedPage >= 0 && requestedPage < pages.length
                ? requestedPage
                : (selectedPart ? selectedPart.pageIndex : 0));
        } catch (error) {
            console.error('Erreur détaillée de chargement de la formation:', error);
            const isLocalFile = window.location.protocol === 'file:';
            elements.status.textContent = isLocalFile
                ? 'La formation doit être ouverte depuis un serveur web.'
                : 'Impossible de charger le contenu de la formation.';
            elements.content.innerHTML = isLocalFile
                ? '<p class="formation-error">Ouvrez ce projet avec un serveur local (Live Server ou Python) puis rechargez la page.</p>'
                : `<p class="formation-error">Le contenu est momentanément indisponible. Rechargez la page et réessayez.<br><small style="font-weight:normal;opacity:0.85;">Détail : ${escapeHtml(error.message || String(error))}</small></p>`;
        }
    }

    function init() {
        const elements = getElements();
        if (!elements.root) return;

        // Boutons de navigation précédente / suivante
        elements.previous.addEventListener('click', () => showPage(currentPage - 1));
        elements.next.addEventListener('click', () => showPage(currentPage + 1));

        // Recherche
        elements.search.addEventListener('submit', event => {
            event.preventDefault();
            searchPages(new FormData(elements.search).get('query') || '');
        });

        // Bascule sommaire (flèche flottante)
        elements.tocToggle.addEventListener('click', () => {
            setTocCollapsed(!elements.layout.classList.contains('toc-collapsed'));
        });

        // Fermeture via le fond d'écran sur mobile
        if (elements.backdrop) {
            elements.backdrop.addEventListener('click', () => {
                setTocCollapsed(true);
            });
        }

        // Navigation clavier (Flèches gauche / droite sur PC)
        window.addEventListener('keydown', (e) => {
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
            if (e.key === 'ArrowRight' || e.key === 'Right') {
                e.preventDefault();
                if (currentPage < pages.length - 1) showPage(currentPage + 1);
            } else if (e.key === 'ArrowLeft' || e.key === 'Left') {
                e.preventDefault();
                if (currentPage > 0) showPage(currentPage - 1);
            }
        });

        // Navigation tactile (balayer de la main / swipe sur mobile)
        let touchStartX = 0;
        let touchStartY = 0;

        window.addEventListener('touchstart', (e) => {
            if (!e.touches || !e.touches[0]) return;
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
        }, { passive: true });

        window.addEventListener('touchend', (e) => {
            if (!e.changedTouches || !e.changedTouches[0]) return;
            const touchEndX = e.changedTouches[0].clientX;
            const touchEndY = e.changedTouches[0].clientY;
            const deltaX = touchEndX - touchStartX;
            const deltaY = touchEndY - touchStartY;

            // Détection du geste de balayage horizontal
            if (Math.abs(deltaX) > 48 && Math.abs(deltaX) > Math.abs(deltaY) * 1.3) {
                if (deltaX < 0) {
                    // Balayage vers la gauche -> leçon / page suivante
                    if (currentPage < pages.length - 1) showPage(currentPage + 1);
                } else {
                    // Balayage vers la droite -> leçon / page précédente
                    if (currentPage > 0) showPage(currentPage - 1);
                }
            }
        }, { passive: true });

        // Réajustement de la position du bouton sommaire lors du redimensionnement
        window.addEventListener('resize', () => {
            setTocCollapsed(elements.layout.classList.contains('toc-collapsed'));
        });

        loadFormation({ preview: document.body.dataset.page !== 'formation-reader' });
    }

    window.loadWebFormation = loadFormation;
    window.initWebFormation = init;
    document.addEventListener('DOMContentLoaded', init);
})();
