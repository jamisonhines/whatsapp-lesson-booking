/* Lessons Sender launcher: the identity macOS privacy (TCC) sees for each app.
 *
 * Built by launcher/appbuild.py (copied from whatsapp-board efb0885, first from a
 * probe branch 68712e6). launchd starts the binary from its .app; Python runs inside this same
 * process (embedded, no exec and no child), so the grants on "Lessons Sender"
 * (Full Disk Access and Accessibility) go to that app, not to other programs.
 *
 * A grant is system wide, so before Python starts the binary refuses unless:
 *  - it runs as the uid it was built for (ALLOWED_UID), real and effective;
 *  - every folder from the user's home (from the user record, never $HOME) down to the code
 *    folder, and everything inside the code folder, is a plain folder or file (no links, no
 *    fifos, no hard-linked files), owned by that uid, not writable by group or others, and has
 *    no ACL entry that lets anyone write.
 * Arguments, argv[0] and the environment are ignored: Python gets a fixed argv (-I -B and the
 * entry script) and a fixed environment. Hardened runtime (codesign -o runtime) blocks DYLD_*.
 */
#include <Python.h>
#include <errno.h>
#include <fts.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <pwd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef ALLOWED_UID
#error "build with -DALLOWED_UID=<uid of the instructor's user>"
#endif
#ifndef APP_TAG
#error "build with -DAPP_TAG=\"lessons-sender\""
#endif
#ifndef CODE_REL
#error "build with -DCODE_REL=\"Library/Application Support/<app>/code\""
#endif
#ifndef ENTRY
#error "build with -DENTRY=\"run_<app>.py\""
#endif

#define EX_REFUSED 78
#define FIXED_PATH "/usr/bin:/bin:/usr/sbin:/sbin"

extern char **environ;

static int refuse(const char *why) {
    fprintf(stderr, "%s: refused, %s\n", APP_TAG, why);
    return EX_REFUSED;
}

/* NULL when the entry is fine, else the refusal reason. */
static const char *acl_reason(const char *path) {
    acl_t acl = acl_get_link_np(path, ACL_TYPE_EXTENDED);
    if (!acl) return (errno == ENOENT || errno == ENOTSUP || errno == 0) ? NULL : "walk failed";
    const char *why = NULL;
    acl_entry_t e;
    int which = ACL_FIRST_ENTRY;
    static const acl_perm_t writes[] = {
        ACL_WRITE_DATA, ACL_APPEND_DATA, ACL_ADD_SUBDIRECTORY, ACL_DELETE, ACL_DELETE_CHILD,
        ACL_WRITE_ATTRIBUTES, ACL_WRITE_EXTATTRIBUTES, ACL_WRITE_SECURITY, ACL_CHANGE_OWNER};
    while (!why && acl_get_entry(acl, which, &e) == 0) {
        which = ACL_NEXT_ENTRY;
        acl_tag_t tag;
        acl_permset_t ps;
        if (acl_get_tag_type(e, &tag) != 0 || acl_get_permset(e, &ps) != 0) { why = "walk failed"; break; }
        if (tag != ACL_EXTENDED_ALLOW) continue;
        for (size_t i = 0; i < sizeof writes / sizeof writes[0]; i++)
            if (acl_get_perm_np(ps, writes[i]) == 1) { why = "acl lets others write"; break; }
    }
    acl_free(acl);
    return why;
}

/* NULL when the entry is fine, else the refusal reason. */
static const char *entry_reason(const char *path, const struct stat *st) {
    if (S_ISLNK(st->st_mode)) return "link in code";
    if (!S_ISDIR(st->st_mode) && !S_ISREG(st->st_mode)) return "not a plain file or folder";
    if (st->st_uid != getuid()) return "not owned by this user";
    if (st->st_mode & (S_IWGRP | S_IWOTH)) return "writable by others";
    if (S_ISREG(st->st_mode) && st->st_nlink != 1) return "hard link in code";
    return acl_reason(path);
}

/* Each folder from root down to code (both included), one path component at a time. */
static const char *ancestors_reason(const char *root, const char *rel) {
    char path[PATH_MAX], part[PATH_MAX];
    struct stat st;
    if (snprintf(path, sizeof path, "%s", root) >= (int)sizeof path) return "path too long";
    if (snprintf(part, sizeof part, "%s", rel) >= (int)sizeof part) return "path too long";
    for (char *tok = part;;) {
        if (lstat(path, &st) != 0) return "code missing";
        const char *why = entry_reason(path, &st);
        if (!why && !S_ISDIR(st.st_mode)) why = "not a plain file or folder";
        if (why) return why;
        if (!tok) return NULL;
        char *slash = strchr(tok, '/');
        if (slash) *slash = '\0';
        size_t n = strlen(path);
        if (snprintf(path + n, sizeof path - n, "/%s", tok) >= (int)(sizeof path - n)) return "path too long";
        tok = slash ? slash + 1 : NULL;
    }
}

/* Everything inside the code folder, without following links. */
static const char *tree_reason(const char *code) {
    char *roots[] = {(char *)code, NULL};
    FTS *fts = fts_open(roots, FTS_PHYSICAL | FTS_NOCHDIR, NULL);
    if (!fts) return "walk failed";
    const char *why = NULL;
    FTSENT *e;
    errno = 0;
    while (!why && (e = fts_read(fts)) != NULL) {
        switch (e->fts_info) {
        case FTS_DP: continue;  /* postorder visit of a folder already checked */
        case FTS_DNR: case FTS_ERR: case FTS_NS: case FTS_NSOK: why = "walk failed"; break;
        default: why = entry_reason(e->fts_accpath, e->fts_statp);
        }
    }
    if (!why && errno != 0) why = "walk failed";
    fts_close(fts);
    return why;
}

int main(int argc, char **argv) {
    (void)argc;
    (void)argv;
    if (getuid() != (uid_t)ALLOWED_UID || geteuid() != (uid_t)ALLOWED_UID || getgid() != getegid())
        return refuse("wrong user");
    umask(077);
    struct passwd *pw = getpwuid(getuid());
    if (!pw || !pw->pw_dir || !pw->pw_name || pw->pw_dir[0] != '/') return refuse("no home");
    char root[PATH_MAX], code[PATH_MAX], script[PATH_MAX], exe[PATH_MAX], real_exe[PATH_MAX];
#ifdef ROOT_DIR
    snprintf(root, sizeof root, "%s", ROOT_DIR); /* tests only */
#else
    if (snprintf(root, sizeof root, "%s", pw->pw_dir) >= (int)sizeof root) return refuse("path too long");
#endif
    if (snprintf(code, sizeof code, "%s/%s", root, CODE_REL) >= (int)sizeof code ||
        snprintf(script, sizeof script, "%s/%s", code, ENTRY) >= (int)sizeof script)
        return refuse("path too long");

    const char *why = ancestors_reason(root, CODE_REL);
    if (!why) {
        struct stat st;
        if (lstat(script, &st) != 0) why = "code missing";
        else if (S_ISLNK(st.st_mode)) why = "link in code";
        else if (!S_ISREG(st.st_mode)) why = "not a plain file or folder";
    }
    if (!why) why = tree_reason(code);
    if (why) return refuse(why);

    /* The real path of this binary, never argv[0]: Python derives sys.executable from it. */
    uint32_t size = sizeof exe;
    if (_NSGetExecutablePath(exe, &size) != 0 || !realpath(exe, real_exe)) return refuse("no executable path");

    static char e_home[PATH_MAX + 8], e_user[300], e_logname[300], e_tmp[PATH_MAX + 8];
    char tmp[PATH_MAX];
    if (confstr(_CS_DARWIN_USER_TEMP_DIR, tmp, sizeof tmp) == 0 || tmp[0] != '/') snprintf(tmp, sizeof tmp, "/tmp/");
    snprintf(e_home, sizeof e_home, "HOME=%s", pw->pw_dir);
    snprintf(e_user, sizeof e_user, "USER=%s", pw->pw_name);
    snprintf(e_logname, sizeof e_logname, "LOGNAME=%s", pw->pw_name);
    snprintf(e_tmp, sizeof e_tmp, "TMPDIR=%s", tmp);
    static char *fixed_env[] = {NULL, NULL, NULL, "PATH=" FIXED_PATH, NULL, "LANG=en_US.UTF-8", NULL};
    fixed_env[0] = e_home;
    fixed_env[1] = e_user;
    fixed_env[2] = e_logname;
    fixed_env[4] = e_tmp;
    environ = fixed_env;

    /* -I: isolated (ignores PYTHON* variables and user site-packages); -B: no .pyc writes. */
    char *py_argv[] = {real_exe, "-I", "-B", script, NULL};
    return Py_BytesMain(4, py_argv);
}
