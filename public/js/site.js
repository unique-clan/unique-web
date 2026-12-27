(function () {
    "use strict";
    const root = document.documentElement;
    const all = (selector, parent = document) => Array.from(parent.querySelectorAll(selector));

    const themeColor = document.querySelector('meta[name="theme-color"]');
    function setTheme(theme) {
        root.dataset.theme = theme;
        themeColor.content = theme === "dark" ? "#151618" : "#ffffff";
    }
    setTheme(root.dataset.theme);
    document.getElementById("themeToggle").addEventListener("click", () => {
        const next = root.dataset.theme === "dark" ? "light" : "dark";
        setTheme(next);
        try {
            localStorage.setItem("theme", next);
        } catch (e) {
        }
    });

    all('[role="tablist"]').forEach((list) => {
        const tabs = all('[role="tab"]', list);
        const panelOf = (tab) => document.getElementById(tab.getAttribute("aria-controls"));
        const fromHash = () => tabs.find((tab) => tab.hash === location.hash);

        function select(active) {
            tabs.forEach((tab) => {
                const isActive = tab === active;
                tab.setAttribute("aria-selected", String(isActive));
                tab.tabIndex = isActive ? 0 : -1;
                panelOf(tab).hidden = !isActive;
            });
        }
        function open(tab) {
            select(tab);
            history.replaceState(null, "", tab.hash);
        }

        tabs.forEach((tab, i) => {
            tab.addEventListener("click", (e) => {
                e.preventDefault();
                open(tab);
            });
            tab.addEventListener("keydown", (e) => {
                const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                if (!step) return;
                e.preventDefault();
                const next = tabs[(i + step + tabs.length) % tabs.length];
                open(next);
                next.focus();
            });
        });
        window.addEventListener("hashchange", () => {
            const tab = fromHash();
            if (tab) select(tab);
        });
        select(fromHash() || tabs[0]);
        if (fromHash()) window.addEventListener("load", () => list.scrollIntoView());
    });

    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    all("table.sortable").forEach((table) => {
        const headers = all("thead th", table);
        const value = (row, i) => row.cells[i].dataset.sort || row.cells[i].textContent.trim();

        function sortBy(index, direction) {
            const sign = direction === "ascending" ? 1 : -1;
            const rows = Array.from(table.tBodies[0].rows);
            rows.sort((a, b) => sign * collator.compare(value(a, index), value(b, index)));
            table.tBodies[0].append(...rows);
            headers.forEach((th, i) => {
                if (i === index) th.setAttribute("aria-sort", direction);
                else th.removeAttribute("aria-sort");
            });
        }

        headers.forEach((th, i) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = th.textContent;
            th.replaceChildren(button);
            button.addEventListener("click", () => {
                sortBy(i, th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending");
            });
        });
        sortBy(0, "ascending");
    });

    all("[data-copy]").forEach((button) => {
        const label = button.querySelector("code");
        button.addEventListener("click", async () => {
            let result = "Copied";
            try {
                await navigator.clipboard.writeText(button.dataset.copy);
            } catch (e) {
                result = "Couldn't copy";
            }
            label.textContent = result;
            setTimeout(() => (label.textContent = button.dataset.copy), 1500);
        });
    });

    const playerFilter = document.querySelector("[data-player-filter]");
    if (playerFilter) {
        const names = all(".player-names li");
        const groups = all(".spectators, .server, .location");
        const empty = document.querySelector("[data-player-filter-empty]");
        const filter = () => {
            const wanted = playerFilter.value.trim().toLowerCase();
            names.forEach((li) => (li.hidden = !li.dataset.name.includes(wanted)));
            groups.forEach((el) => (el.hidden = wanted !== "" && !el.querySelector(".player-names li:not([hidden])")));
            empty.hidden = wanted === "" || names.some((li) => !li.hidden);
        };
        playerFilter.addEventListener("input", filter);
        filter();
    }

    all("a[data-video]").forEach((link) => {
        link.addEventListener("click", (e) => {
            if (e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            const player = document.createElement("iframe");
            player.src = `https://www.youtube-nocookie.com/embed/${link.dataset.video}?autoplay=1`;
            player.title = link.getAttribute("aria-label");
            player.allow = "autoplay; encrypted-media; picture-in-picture; web-share; fullscreen";
            player.referrerPolicy = "strict-origin-when-cross-origin";
            const box = document.createElement("div");
            box.className = "shot video-link";
            box.append(player);
            link.replaceWith(box);
            player.focus();
        });
    });

    const tocLinks = all(".toc a");
    if (tocLinks.length) {
        const sections = tocLinks.map((link) => document.querySelector(link.hash));
        const mark = () => {
            const atEnd = window.innerHeight + window.scrollY >= root.scrollHeight - 2;
            const passed = sections.filter((section) => section.getBoundingClientRect().top < 160).length;
            const current = atEnd ? sections.length - 1 : Math.max(0, passed - 1);
            tocLinks.forEach((link, i) => {
                if (i === current) link.setAttribute("aria-current", "true");
                else link.removeAttribute("aria-current");
            });
        };
        window.addEventListener("scroll", mark, { passive: true });
        window.addEventListener("resize", mark);
        mark();
    }

    const zoomLinks = all("a[data-zoom]");
    if (zoomLinks.length) {
        const dialog = document.createElement("dialog");
        dialog.className = "lightbox";
        const img = document.createElement("img");
        dialog.append(img);
        document.body.append(dialog);
        dialog.addEventListener("click", () => dialog.close());
        zoomLinks.forEach((link) => {
            link.addEventListener("click", (e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey) return;
                e.preventDefault();
                img.src = link.href;
                img.alt = link.querySelector("img").alt;
                dialog.showModal();
            });
        });
    }
})();
