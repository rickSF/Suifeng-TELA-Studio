// Loaded only for opt-in attention on the single-GPU Linux CLI.
#include <Python.h>
#include <cstdint>
#include <cstdio>
#include <mutex>
static PyObject* dispatch = nullptr;
static bool initialize() {
    if (Py_IsInitialized()) return false;
    PyConfig config;
    PyConfig_InitIsolatedConfig(&config);
    config.install_signal_handlers=0;
    config.write_bytecode=0;
    config.site_import=0;
    auto status=PyConfig_SetString(&config,&config.program_name,L"/root/miniconda3/bin/python");
    if (!PyStatus_Exception(status)) status=Py_InitializeFromConfig(&config);
    PyConfig_Clear(&config);
    if (PyStatus_Exception(status)) return false;
    const char* script =
        "import sys\n"
        "sys.path.extend(['/root/magi-v12/v132','/root/magi-v12/v132/deps',"
        "'/root/suifeng-v12-5ef260a/studio/tools/breeze/runtime/venv/lib/python3.12/site-packages',"
        "'/root/miniconda3/lib/python3.12/site-packages'])\n"
        "from studio_attention import run\n";
    if (PyRun_SimpleString(script)==0) {
        dispatch=PyObject_GetAttrString(PyImport_AddModule("__main__"),"run");
    }
    PyEval_SaveThread();
    return dispatch!=nullptr;
}
extern "C" int magi_attention(const void* q,const void* k,const void* v,const void* sinks,
                             void* y,void* stream,int n,int frames,int h,int w,int first,int method) {
    static bool ready=initialize();
    if (!ready) return 0;
    auto state=PyGILState_Ensure();
    auto ptr=[](const void* x){return static_cast<unsigned long long>(reinterpret_cast<uintptr_t>(x));};
    PyObject* result=PyObject_CallFunction(dispatch,"KKKKKKiiiiii",ptr(q),ptr(k),ptr(v),ptr(sinks),ptr(y),ptr(stream),
                                            n,frames,h,w,first,method);
    int ret=result==Py_True ? 1 : 0;
    if (!result) {
        if (PyErr_ExceptionMatches(PyExc_ImportError) || PyErr_ExceptionMatches(PyExc_AttributeError)) ret=0;
        else ret=-1;
        PyErr_Print();
    }
    Py_XDECREF(result);
    PyGILState_Release(state);
    return ret;
}
